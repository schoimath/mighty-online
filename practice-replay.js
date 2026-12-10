import {jokerWasPlayed} from './table-joker.js';

// A practice hand lives on one device. Keep small, read-only positions for
// review, separate from live state, legal actions, clocks and room messages.
const clone = value => structuredClone(value);
const copyMoves = moves => moves.map(move => ({...move}));

function position(round) {
  return {
    phase:round.phase, dealNo:round.dealNo, trickNo:round.trickNo, turn:round.turn,
    hands:round.hands.map(hand => [...hand]), kitty:[...(round.knownKitty ?? round.kitty)],
    captured:round.captured.map(pile => [...pile]), jokerPlayed:jokerWasPlayed(round),
    discarded:[...round.discarded], bid:round.bid && {...round.bid}, declarer:round.declarer,
    call:round.call && {...round.call}, friend:round.friend, publicFriendKnown:round.friendKnown,
    table:copyMoves(round.trick), winner:null, trickPoints:null, result:null
  };
}

function append(record, event, state) {
  record.steps.push({event, state});
}

export function startPracticeReplay(round, seat, names) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 4 || round.phase !== 'bid') return null;
  const record = {format:1, seat, names:[...names], rules:{...round.rules}, scoringVersion:round.scoringVersion, steps:[]};
  append(record, {type:'deal', firstSeat:round.firstSeat}, position(round));
  return record;
}

// Called *after* the engine has accepted the complete command. In particular,
// an invalid second choice in a combined mobile preparation creates no steps.
export function recordPracticeTurn(record, round, seat, action, assisted = false) {
  if (!record || record.steps.at(-1).event.type === 'result') return;
  const previous = record.steps.at(-1).state;
  const state = position(round), actor = assisted ? {seat, assisted:true} : {seat};
  if (previous.dealNo !== round.dealNo) {
    const misdeal = action.type === 'misdeal' ? round.lastMisdeal : null;
    append(record, misdeal ? {type:'misdeal', ...actor, hand:[...misdeal.hand], points:misdeal.points} :
      {type:'pass', ...actor}, {...previous, turn:null});
    append(record, {type:'deal', firstSeat:round.firstSeat, reason:misdeal ? 'misdeal' : 'allPass'}, state);
    return;
  }
  switch (action.type) {
    case 'bid':
      append(record, {type:'bid', ...actor, suit:round.bid.suit, points:round.bid.points}, state);
      break;
    case 'pass':
      append(record, {type:'pass', ...actor}, state);
      break;
    case 'prepare':
    case 'discard': {
      const combined = action.type === 'prepare';
      append(record, {type:'discard', ...actor, cards:[...round.discarded], contract:{...round.bid}},
        combined ? {...state, phase:'friend', call:null, friend:null, publicFriendKnown:false} : state);
      if (combined) append(record, {type:'friend', ...actor, ...round.call}, state);
      break;
    }
    case 'friend':
      append(record, {type:'friend', ...actor, ...round.call}, state);
      break;
    case 'play': {
      const ended = !round.trick.length && round.lastTrick;
      if (ended) Object.assign(state, {table:copyMoves(ended.cards), trickNo:ended.number,
        winner:ended.winner, trickPoints:ended.points});
      const move = state.table.at(-1);
      append(record, {type:'play', ...move, ...actor}, state);
      break;
    }
    case 'claim': {
      const setting = round.result.setting;
      // No one played the remainder. Keep the real hands before the claim
      // and distinguish the public winning line from cards actually played.
      state.hands = previous.hands;
      append(record, {type:'claim', ...actor, line:copyMoves(setting.line)}, state);
      break;
    }
    default: return;
  }
  if (round.result) append(record, {type:'result'}, {...state, result:clone(round.result)});
}

export function isCompletedPracticeReplay(record) {
  return record?.format === 1 && Array.isArray(record.steps) && record.steps.at(-1)?.event.type === 'result';
}

export function practiceReplayStep(record, index, {showAll = false} = {}) {
  if (!isCompletedPracticeReplay(record) || !Number.isInteger(index) || index < 0 || index >= record.steps.length) return null;
  const {event:raw, state} = record.steps[index];
  const seat = record.seat, all = showAll === true;
  const dealKnown = all || state.declarer === seat;
  const event = {...raw};
  if (event.type === 'discard' && !dealKnown) delete event.cards;
  const holderKnown = state.call?.kind === 'card' &&
    (all || state.friend === seat || (state.declarer === seat && state.friend === null));
  const friendKnown = Boolean(state.publicFriendKnown || holderKnown);
  // A card friend may know their own role before the table does. Their pile
  // stays face up until the public reveal, just like it did on the live felt.
  const captured = state.captured.map((pile, i) => !all &&
    (i === state.declarer || (state.publicFriendKnown && i === state.friend)) ? null : pile);
  const confirmed = state.phase === 'result' && (event.type === 'claim' || event.type === 'result') &&
    record.steps.at(-1).state.result?.setting?.success === true;
  return clone({
    ...(confirmed ? {settingHands:state.hands} : {}),
    event, phase:state.phase, dealNo:state.dealNo, trickNo:state.trickNo, turn:state.turn,
    seat, hands:state.hands.map((hand, i) => all || i === seat ? hand : null), counts:state.hands.map(h => h.length),
    kitty:dealKnown ? state.kitty : null, discarded:dealKnown ? state.discarded : null,
    declarer:state.declarer, bid:state.bid, call:state.call, friend:friendKnown ? state.friend : null,
    friendKnown, publicFriendKnown:state.publicFriendKnown,
    table:state.table, winner:state.winner, trickPoints:state.trickPoints, captured, jokerPlayed:state.jokerPlayed, result:state.result
  });
}
