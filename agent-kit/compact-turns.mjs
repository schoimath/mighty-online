export const COMPACT_TURN_FORMAT = 'mighty-turn-1';

// This is the format-1 dictionary. Pin its order so future changes to the
// engine cannot reinterpret existing training files. The writer checks the
// actual options before omitting them.
const cardFriends = ['S','H','D','C'].flatMap(suit =>
  ['2','3','4','5','6','7','8','9','10','J','Q','K','A'].map(rank => ({kind:'card', card:suit + rank})));
const ordinaryFriends = [...cardFriends, {kind:'card', card:'JK'}, {kind:'none'}];
const friendLists = new Map([[false, ordinaryFriends], [true, [{kind:'first'}, ...ordinaryFriends]]]);

function checkRequest(request) {
  if (!request?.R || !request.observations || !Array.isArray(request.observations.hand)) {
    throw new Error('Expected a v2 policy request with R and observations.');
  }
  if (request.situation !== undefined && !['bid','discard','friend'].includes(request.situation)) {
    throw new Error('Unknown contract situation in the training record.');
  }
}

function auctionFields(o, situation) {
  const passed = Array(5).fill(false);
  for (const move of o.bidHistory) if (move.pass) passed[move.seat] = true;
  const counts = Array(5).fill(10);
  if (situation === 'discard') counts[o.seat] = 13;
  return {firstSeat:o.bidHistory[0]?.seat ?? o.seat, counts, passed};
}

function sameList(actual, expected, same = (a, b) => a === b) {
  return Array.isArray(actual) && actual.length === expected.length && expected.every((item, i) => same(actual[i], item));
}

function sameFriend(a, b) {
  return a?.kind === b.kind && a.card === b.card && Object.keys(a).length === Object.keys(b).length;
}

function mapRecordedPlays(o, map) {
  let leader = o.contract.seat;
  function visitTrick(plays) {
    for (let i = 0; i < plays.length; i++) plays[i] = map(plays[i], (leader + i) % 5);
  }
  for (const trick of o.playedTricks) {
    visitTrick(trick.cards);
    leader = trick.winner;
  }
  visitTrick(o.trick);
}

export function compactTurn(request) {
  checkRequest(request);
  if (Object.hasOwn(request, 'format')) throw new Error('Expected an uncompressed v2 policy request.');
  const input = structuredClone(request);
  const o = input.observations;
  if (input.situation) {
    const fields = auctionFields(o, input.situation);
    if (o.firstSeat !== fields.firstSeat || !sameList(o.counts, fields.counts) || !sameList(o.passed, fields.passed)) {
      throw new Error('Contract fields disagree with the active seat, phase or auction history.');
    }
    delete o.firstSeat;
    delete o.counts;
    delete o.passed;
    if (input.situation === 'friend') {
      const friends = friendLists.get(input.R.allowFirstFriend);
      if (!friends || !sameList(o.choices.friends, friends, sameFriend)) {
        throw new Error('Friend choices differ from the format-1 dictionary.');
      }
      delete o.choices.friends;
    }
  } else {
    mapRecordedPlays(o, (play, seat) => {
      if (play.seat !== seat) throw new Error('Recorded play order does not match the trick leader.');
      delete play.seat;
      return play;
    });
  }
  return {format:COMPACT_TURN_FORMAT, ...input};
}

export function expandTurn(record) {
  if (record && Object.hasOwn(record, 'format') && record.format !== COMPACT_TURN_FORMAT) {
    throw new Error('Unsupported training turn format: ' + record.format);
  }
  checkRequest(record);
  const input = structuredClone(record);
  if (!Object.hasOwn(input, 'format')) return input;
  delete input.format;
  const o = input.observations;
  if (input.situation) {
    if (Object.hasOwn(o, 'firstSeat') || Object.hasOwn(o, 'counts') || Object.hasOwn(o, 'passed')) {
      throw new Error('Compact contract records cannot override derived fields.');
    }
    const {counts, passed, firstSeat} = auctionFields(o, input.situation);
    // Restore the same insertion order used in G, including JSON.stringify.
    const {seat, dealNo, hand, bid, bidHistory, declarer, ...rest} = o;
    input.observations = {seat, dealNo, hand, counts, passed, bid, bidHistory, declarer, firstSeat, ...rest};
    if (input.situation === 'friend') {
      const list = friendLists.get(input.R.allowFirstFriend);
      if (!list || Object.hasOwn(o.choices, 'friends')) throw new Error('Invalid compact friend choices.');
      o.choices.friends = structuredClone(list);
    }
  } else {
    mapRecordedPlays(o, (play, seat) => {
      if (Object.hasOwn(play, 'seat')) throw new Error('Compact plays cannot override the derived seat.');
      return {seat, ...play};
    });
  }
  return input;
}
