import assert from 'node:assert/strict';
import test from 'node:test';
import {cardPoints, createGame as rawDeal, DECK, pointsIn} from '../engine.js';
import {rngFor} from '../lab/game.js';
import {applyAction, awardFinalTwenty, createGame, getSpectatorView, getTableBotObservation, getView, misdealPoints} from '../table-deal.js';
import {LEGACY_TABLE_SCORING_VERSION, TABLE_SCORING_VERSION} from '../table-scoring.js';

function pass(game, random) {
  applyAction(game, game.turn, {type: 'pass'}, random);
}

function winAuction(allowFirstFriend) {
  const game = createGame({random:rngFor(317), rules:{allowFirstFriend}});
  applyAction(game, 0, {type:'bid', suit:'H', points:14});
  for (let seat = 1; seat < 5; seat++) pass(game);
  return game;
}

test('preparing the contract, burial and friend matches legacy turns and preserves both private bot observations', () => {
  const original = winAuction(true), hand = original.hands[0];
  const cards = hand.slice(0,3), contract = {suit:'D', points:16};
  const calls = [{kind:'card',card:original.hands[1][0]}, {kind:'card',card:cards[0]},
    {kind:'card',card:hand[3]}, {kind:'first'}, {kind:'none'}];
  for (const friend of calls) {
    const legacy = structuredClone(original), combined = structuredClone(original);
    const legacyHistory = [], combinedHistory = [];
    applyAction(legacy, 0, {type:'discard', cards, contract}, undefined, legacyHistory);
    applyAction(legacy, 0, {type:'friend', ...friend}, undefined, legacyHistory);
    const action = {type:'prepare', cards, contract, friend};
    applyAction(combined, 0, action, undefined, combinedHistory);
    assert.deepEqual(combined, legacy);
    assert.deepEqual(combinedHistory, legacyHistory);
    const [burial, call] = combinedHistory;
    assert.equal(burial.observation.scoringVersion, TABLE_SCORING_VERSION);
    assert.equal(burial.observation.phase, 'discard');
    assert.deepEqual(burial.action.contract, {seat:0,...contract});
    assert.equal(call.observation.phase, 'friend');
    assert.deepEqual(call.observation.hand, hand.slice(3));
    assert.deepEqual(call.observation.discarded, cards);
    assert.equal(combined.phase, 'play');
    assert.equal(combined.turn, 0);
    assert.throws(() => applyAction(combined, 0, action, undefined, combinedHistory));
    assert.deepEqual(combinedHistory, legacyHistory);
    assert.deepEqual(combined, legacy);
  }
});

test('discard choices are private and invalid combined preparations leave the original turn and memory intact', () => {
  const game = winAuction(false), cards = game.hands[0].slice(0,3);
  const choices = getView(game,0).choices.discardFriends;
  assert.deepEqual(choices, [...DECK.map(card => ({kind:'card',card})), {kind:'none'}]);
  assert.equal(getView(game,1).choices.discardFriends, undefined);
  assert.equal(getSpectatorView(game).choices.discardFriends, undefined);
  const action = {type:'prepare', cards, friend:{kind:'none'}};
  const before = structuredClone(game), history = [];
  for (const [seat, fields] of [[0,{friend:{kind:'first'}}], [0,{friend:{kind:'card',card:'XX'}}],
    [0,{friend:undefined}], [0,{cards:[cards[0],cards[0],cards[1]]}], [0,{contract:{suit:'D',points:15}}], [1,{}]]) {
    assert.throws(() => applyAction(game, seat, {...action, ...fields}, undefined, history));
    assert.deepEqual(game, before);
    assert.deepEqual(history, []);
  }
});

test('misdeal points are separate from captured points and only offered privately on the first bid', () => {
  assert.equal(misdealPoints(['SA']), 0);
  assert.equal(misdealPoints(['JK']), -1);
  for (const card of DECK.filter(card => card !== 'SA' && card !== 'JK')) {
    const isPointRank = ['10','J','Q','K','A'].includes(card.slice(1));
    assert.equal(misdealPoints([card]), Number(isPointRank), card);
  }
  assert.equal(misdealPoints(['SA','JK','D2']), -1);
  assert.equal(misdealPoints(['SA','D10','JK']), 0);
  assert.equal(misdealPoints(['DA','JK']), 0);
  assert.equal(misdealPoints(['S10','HJ','DQ','CK','HA']), 5);
  assert.equal(pointsIn(['SA','D10','JK']), 2);
  for (const [seat, [seed, points]] of [[99,0],[575,0],[192,0],[84,0],[66,-1]].entries()) {
    const game = createGame({firstSeat:seat, random:rngFor(seed)});
    assert.deepEqual(game.hands, rawDeal({random:rngFor(seed)}).hands);
    assert.equal(game.misdealCount, 0);
    assert.equal(getView(game,seat).misdealPoints, points);
    assert.equal(getTableBotObservation(game,seat).choices.misdeal, true);
    for (const viewer of [getSpectatorView(game), getView(game,(seat+1)%5)]) {
      assert.equal(viewer.misdealPoints, undefined);
      assert.equal(viewer.choices.misdeal, undefined);
    }
    assert.throws(() => applyAction(game,(seat+1)%5,{type:'misdeal',dealNo:1}));
  }
  const game = createGame({random:rngFor(0)}), before = structuredClone(game);
  assert.throws(() => applyAction(game,0,{type:'misdeal',dealNo:1}));
  assert.deepEqual(game, before);
});

test('a pending spade bid never switches the ace used for misdeal eligibility', () => {
  for (const [seed, honorsAndJoker, expectedPoints] of [
    [132, ['DA'], 1], [1425, ['SA'], 0], [5915, ['DA','SA'], 1],
    [5459, ['DA','JK','SA'], 0], [8556, ['DA','DQ','JK'], 1], [2565, ['DA','DQ','JK','SA'], 1]
  ]) {
    const game = createGame({random:rngFor(seed)});
    applyAction(game, 0, {type:'bid', points:14, suit:'S'});
    const next = getView(game, 1);
    assert.deepEqual(next.hand.filter(card => cardPoints(card) || card === 'JK').sort(), honorsAndJoker);
    assert.equal(misdealPoints(next.hand), expectedPoints);
    const declare = () => applyAction(game, 1, {type:'misdeal', dealNo:game.dealNo}, rngFor(0));
    if (expectedPoints > 0) {
      assert.equal(next.choices.misdeal, undefined);
      assert.throws(declare, /딜미스/);
    } else {
      assert.equal(next.choices.misdeal, true);
      declare();
      assert.equal(getSpectatorView(game).lastMisdeal.points, expectedPoints);
    }
  }
});

test('eligible players bid directly, preserving the other players’ first-turn choices', () => {
  const game = createGame({firstSeat:2,random:rngFor(30579)});
  const hands = structuredClone(game.hands);
  for (const invalid of [{redeal:false,dealNo:1}, {}, {dealNo:2}]) {
    assert.throws(() => applyAction(game,2,{type:'misdeal',...invalid}));
  }
  assert.equal(getView(game,2).choices.misdeal, true);
  applyAction(game,2,{type:'bid',points:14,suit:'H'});
  assert.equal(game.turn, 3);
  assert.deepEqual(game.hands, hands);
  assert.deepEqual(game.bidHistory, [{seat:2,points:14,suit:'H'}]);
  assert.throws(() => applyAction(game,2,{type:'misdeal',dealNo:1}));
  pass(game);
  assert.equal(getView(game,4).choices.misdeal, true);
  applyAction(game,4,{type:'bid',points:15,suit:'H'});
  pass(game); pass(game); pass(game);
  assert.equal(game.phase, 'discard');
  assert.equal(game.declarer, 4);
  const repeat = createGame({firstSeat:0,random:rngFor(99)});
  applyAction(repeat,0,{type:'bid',points:14,suit:'H'});
  applyAction(repeat,1,{type:'bid',points:15,suit:'H'});
  pass(repeat); pass(repeat); pass(repeat);
  assert.equal(repeat.turn, 0);
  assert.equal(getView(repeat,0).choices.misdeal, undefined);
});

test('each misdeal restarts both dealing and bidding from the declaring seat', () => {
  function assertRedraw(game, seed, openingSeat) {
    const expected = rawDeal({random:rngFor(seed)});
    const clockwiseHands = [...game.hands.slice(openingSeat), ...game.hands.slice(0,openingSeat)];
    assert.deepEqual(clockwiseHands, expected.hands);
    assert.deepEqual(game.kitty, expected.kitty);
    assert.deepEqual([...game.hands.flat(),...game.kitty].sort(), [...DECK].sort());
    assert.deepEqual([game.firstSeat,game.turn], [openingSeat,openingSeat]);
    assert.deepEqual(game.bidHistory, []);
    assert.equal(game.bid, null);
    assert.deepEqual(game.passed, Array(5).fill(false));
  }
  const game = createGame({firstSeat:2,random:rngFor(30579), rules:{minBid:16}});
  applyAction(game,2,{type:'bid',points:16,suit:'H'});
  pass(game);
  const declared = [...game.hands[4]];
  const history = [];
  applyAction(game,4,{type:'misdeal',dealNo:1},rngFor(192),history);
  assertRedraw(game,192,4);
  assert.deepEqual(history, []);
  assert.deepEqual([game.dealNo,game.misdealCount,game.rules.minBid], [2,1,16]);
  assert.equal(getSpectatorView(game).redealReason, 'misdeal');
  for (const viewer of [getSpectatorView(game), ...game.hands.map((_,s) => getView(game,s))]) {
    assert.deepEqual(viewer.lastMisdeal, {seat:4,dealNo:1,points:0,hand:declared});
    viewer.lastMisdeal.hand.pop();
    assert.deepEqual(game.lastMisdeal.hand, declared);
  }
  assert.equal(getTableBotObservation(game,4).lastMisdeal, undefined);
  pass(game); pass(game);
  assert.equal(getView(game,1).choices.misdeal, true);
  assert.throws(() => applyAction(game,1,{type:'misdeal',dealNo:1}));
  const secondHand = [...game.hands[1]];
  applyAction(game,1,{type:'misdeal',dealNo:2},rngFor(0));
  assertRedraw(game,0,1);
  assert.deepEqual([game.dealNo,game.misdealCount], [3,2]);
  assert.deepEqual(game.lastMisdeal, {seat:1,dealNo:2,points:0,hand:secondHand});

  for (let n = 0; n < 5; n++) pass(game,rngFor(14));
  assert.deepEqual([game.firstSeat,game.turn,game.dealNo,game.misdealCount], [2,2,4,2]);
  assert.equal(game.redealReason,'allPass');
  assert.equal(game.lastMisdeal,null);
});

test('suited 20 can be overcalled only by NT 20, which closes immediately without adding fictitious passes', () => {
  for (const suit of ['S','H','D','C']) {
    const game = createGame({random:rngFor(30579)}), kitty = [...game.kitty];
    pass(game);
    applyAction(game,1,{type:'bid',points:20,suit});
    assert.deepEqual([game.phase, game.declarer, game.turn, game.hands[1].length], ['bid',null,2,10]);
    assert.deepEqual(game.kitty, kitty);
    for (const {choices} of [getView(game,2),getTableBotObservation(game,2)]) {
      assert.deepEqual(choices.bids, [{points:20,suit:'N'}]);
      assert.equal(choices.canPass, true);
      assert.equal(choices.misdeal, true);
    }
    assert.throws(() => applyAction(game,0,{type:'bid',points:20,suit:'N'}));
    assert.throws(() => applyAction(game,2,{type:'bid',points:20,suit:'H'}));
    applyAction(game,2,{type:'bid',points:20,suit:'N'});
    assert.deepEqual([game.phase, game.declarer, game.turn, game.hands[2].length], ['discard',2,2,13]);
    assert.deepEqual(game.knownKitty, kitty);
    assert.deepEqual(game.passed, [true,false,false,false,false]);
    assert.deepEqual(game.bidHistory, [{seat:0,pass:true},{seat:1,points:20,suit},{seat:2,points:20,suit:'N'}]);
  }
  const opening = createGame({firstSeat:1,random:rngFor(30579)});
  applyAction(opening,1,{type:'bid',points:20,suit:'N'});
  assert.equal(opening.phase, 'discard');
  assert.deepEqual(opening.bidHistory, [{seat:1,points:20,suit:'N'}]);
  assert.throws(() => applyAction(opening,2,{type:'misdeal',dealNo:1}));
});

test('suited 20 wins when all other seats have passed, including passes before the bid', () => {
  for (const earlierPasses of [0,2,4]) {
    const game = createGame({random:rngFor(0)}), kitty = [...game.kitty];
    for (let n = 0; n < earlierPasses; n++) pass(game);
    const bidder = game.turn;
    applyAction(game,bidder,{type:'bid',points:20,suit:'H'});
    for (let seat = earlierPasses+1; seat < 5; seat++) {
      assert.equal(game.turn, seat);
      assert.equal(game.phase, 'bid');
      pass(game);
    }
    assert.deepEqual([game.phase, game.declarer, game.turn, game.hands[bidder].length], ['discard',bidder,bidder,13]);
    assert.deepEqual(game.knownKitty, kitty);
    assert.deepEqual(game.bidHistory, Array.from({length:5}, (_,seat) =>
      seat === bidder ? {seat,points:20,suit:'H'} : {seat,pass:true}));
  }
});

test('an archived auction ending immediately on suited 20 retains the recorded passes and bidder', () => {
  const game = createGame({random:rngFor(0)});
  pass(game);
  const original = structuredClone(game);
  for (const [seat,action] of [[1,{type:'pass'}],[1,{type:'bid',points:19,suit:'H'}],
    [0,{type:'bid',points:20,suit:'H'}],[1,{type:'bid',points:20,suit:'?'}]]) {
    assert.throws(() => awardFinalTwenty(game,seat,action));
    assert.deepEqual(game,original);
  }
  awardFinalTwenty(game,1,{type:'bid',points:20,suit:'H'});
  assert.deepEqual([game.phase,game.declarer,game.hands[1].length], ['discard',1,13]);
  assert.deepEqual(game.knownKitty,original.kitty);
  assert.deepEqual(game.passed,original.passed);
  assert.deepEqual(game.bidHistory, [{seat:0,pass:true},{seat:1,points:20,suit:'H'}]);
});

test('a suited 20 preserves first-turn misdeal rights, and a successful claim cancels the bid', () => {
  const game = createGame({firstSeat:1,random:rngFor(30579)});
  applyAction(game,1,{type:'bid',points:20,suit:'H'});
  const hand = [...game.hands[2]];
  applyAction(game,2,{type:'misdeal',dealNo:1},rngFor(14));
  assert.deepEqual([game.phase, game.firstSeat, game.turn, game.dealNo, game.bid], ['bid',2,2,2,null]);
  assert.deepEqual(game.bidHistory, []);
  assert.deepEqual(game.lastMisdeal, {seat:2,dealNo:1,points:0,hand});

  const returning = createGame({firstSeat:2,random:rngFor(30579)});
  applyAction(returning,2,{type:'bid',points:14,suit:'H'});
  applyAction(returning,3,{type:'bid',points:20,suit:'H'});
  pass(returning); pass(returning); pass(returning);
  assert.equal(returning.turn, 2);
  assert.deepEqual(getView(returning,2).choices.bids, [{points:20,suit:'N'}]);
  assert.equal(getView(returning,2).choices.misdeal, undefined);
  assert.throws(() => applyAction(returning,2,{type:'misdeal',dealNo:1}));
});

test('an all-pass auction checks the next deal and rotates the opening seat exactly once', () => {
  const rules = {minBid: 16, allowLastJoker: true};
  const random = rngFor(67);
  const game = createGame({firstSeat: 4, rules, random});
  assert.equal(game.misdealCount, 0);
  for (let n = 0; n < 5; n++) pass(game, random);
  assert.equal(game.dealNo, 2);
  assert.equal(game.firstSeat, 0);
  assert.equal(game.turn, 0);
  assert.equal(game.misdealCount, 0);
  assert.equal(game.scoringVersion, TABLE_SCORING_VERSION);
  assert.equal(getSpectatorView(game).redealReason, 'allPass');
  assert.ok(game.hands.some(hand => misdealPoints(hand) <= 0));
  assert.equal(game.rules.minBid, 16);
  assert.equal(game.rules.allowLastJoker, true);
  assert.deepEqual(game.bidHistory, []);
  for (let n = 0; n < 5; n++) pass(game, rngFor(0));
  assert.equal(game.misdealCount, 0);
  assert.equal(game.dealNo, 3);
  assert.equal(game.turn, 1);
});

test('restored unversioned hands retain their scoring version across all-pass and requested redeals', () => {
  const random = rngFor(67);
  const restored = createGame({firstSeat:4, random});
  delete restored.scoringVersion;
  assert.equal(getView(restored,0).scoringVersion, LEGACY_TABLE_SCORING_VERSION);
  assert.equal(getSpectatorView(restored).scoringVersion, LEGACY_TABLE_SCORING_VERSION);
  assert.equal(getTableBotObservation(restored,0).scoringVersion, LEGACY_TABLE_SCORING_VERSION);
  for (let n = 0; n < 5; n++) pass(restored, random);
  assert.equal(restored.misdealCount, 0);
  for (let n = 0; n < 4; n++) pass(restored);
  applyAction(restored,4,{type:'misdeal',dealNo:restored.dealNo},random);
  assert.equal(restored.misdealCount, 1);
  assert.equal(restored.scoringVersion, LEGACY_TABLE_SCORING_VERSION);
  assert.equal(getSpectatorView(createGame({random})).scoringVersion, TABLE_SCORING_VERSION);
});

test('a broken random source cannot loop forever or partially commit the final pass', () => {
  for (const value of [1 - Number.EPSILON, 1, NaN]) {
    assert.throws(() => createGame({random: () => value}), /난수|섞지/);
  }
  const game = createGame({random: rngFor(0)});
  for (let n = 0; n < 4; n++) pass(game);
  const before = structuredClone(game);
  assert.throws(() => pass(game, () => 1), /난수/);
  assert.deepEqual(game, before);
  pass(game, rngFor(14));
  assert.equal(game.dealNo, 2);
  const pending = createGame({random:rngFor(99)}), original = structuredClone(pending);
  assert.throws(() => applyAction(pending,0,{type:'misdeal',dealNo:1},() => NaN), /난수/);
  assert.deepEqual(pending, original);
});
