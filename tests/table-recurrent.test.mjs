import test from 'node:test';
import assert from 'node:assert/strict';
import {HostSession} from '../session.js';
import {rngFor} from '../lab/game.js';
import {balancedTurn, replayBalancedMemory} from '../lab/table-memory-entry.js';
import {botObservation} from '../engine.js';
import {createLiveEnv, playLiveEpisode} from '../lab/live-game.js';
import {ruleAction} from '../lab/rules-agents.js';
import {decideTableTurn} from '../lab/table-agents.js';
import {conserveMightyOnTrumpAce, conserveOpeningJoker} from '../table-tactics.js';
import {preferTrumpLead} from '../table-trump-lead.js';
import {tablePlayView, withTableStrategy} from '../lab/table-strategy.js';
import {playRequest} from '../agent-kit/protocol.js';

test('preparation decisions preserve the trained seat state through the pickup, revision and friend call', () => {
  const env = createLiveEnv({seed:101,firstSeat:3});
  let memory = null;
  function compare() {
    const view = env.observe(3);
    const expected = withTableStrategy(view, table => balancedTurn(table, rngFor(17), memory));
    const reply = decideTableTurn({modelId:'recurrent_balanced',view,seed:17,memory});
    assert.deepEqual(reply, expected);
    memory = reply.memory;
  }
  compare();
  env.step({type:'bid',suit:'H',points:14});
  for (let i = 0; i < 4; i++) env.step({type:'pass'});
  compare();
  env.step({type:'discard',cards:env.observe(3).hand.slice(0,3),contract:{suit:'D',points:16}});
  compare();
});

test('P history reconstructs the table models’ features throughout a deal for every friend call', () => {
  const calls = ['outside', 'own', 'buried', 'first', 'none'];
  for (const [seat, kind] of calls.entries()) {
    const env = createLiveEnv({seed:105 + seat, firstSeat:seat});
    env.step({type:'bid', suit:'H', points:14});
    for (let i = 0; i < 4; i++) env.step({type:'pass'});
    const buried = env.observe(seat).hand.slice(0,3);
    env.step({type:'discard', cards:buried, contract:{suit:'D', points:16}});
    const card = {own:env.observe(seat).hand[0], buried:buried[0], outside:env.observe((seat+1)%5).hand[0]}[kind];
    env.step(card ? {type:'friend', kind:'card', card} : {type:'friend', kind});
    while (!env.done) {
      const view = env.observe(env.turn);
      const {R, observations} = playRequest(view);
      const fromP = tablePlayView(R, observations);
      for (const key of ['rules','scoringVersion','hand','knownKitty','discarded','bid','bidHistory','counts',
        'selfRole','friend','friendKnown','trickNo','trick','playedTricks','lastTrick','jokerPlayed','captured','scores']) {
        assert.deepEqual(fromP[key], view[key], key + ' in ' + kind + ' on trick ' + view.trickNo);
      }
      env.step({type:'play', ...view.choices.plays.at(-1)});
    }
  }
});

test('four identical models keep separate private memories through worker retries and a rematch', () => {
  const room = new HostSession('방장', undefined, Array(5).fill('recurrent_balanced'));
  const referenceMemory = Array(5).fill(null);
  room.start();
  room.act(0, room.revision, {type:'bid', suit:'N', points:20});
  const seen = new Set();
  let job = 0;
  while (room.round.phase !== 'result') {
    const seat = room.round.turn;
    if (seat === 0) {
      const v = room.view(0).game;
      const action = v.phase === 'discard' ? {type:'discard', cards:v.hand.slice(0,3)}
        : v.phase === 'friend' ? {type:'friend', kind:'none'} : {type:'play', ...v.choices.plays[0]};
      room.act(seat, room.revision, action);
      continue;
    }
    const request = room.botRequest(++job);
    assert.deepEqual(request.memory, referenceMemory[seat]);
    const reply = decideTableTurn(request);
    const view = conserveMightyOnTrumpAce(conserveOpeningJoker(request.view));
    const expected = balancedTurn(view, rngFor(job), referenceMemory[seat]);
    referenceMemory[seat] = expected.memory;
    assert.deepEqual(reply.action, preferTrumpLead(request.view, expected.action));
    assert.deepEqual(reply.memory, expected.memory);
    assert.deepEqual(room.botRequest(job), request);
    assert.ok(!JSON.stringify(room.view(0)).includes('"memory"'));
    if (job % 2) room.runBot(undefined, job);
    else room.runBot(reply.action, job, reply.memory);
    seen.add(seat);
  }
  assert.equal(seen.size, 4);
  room.start();
  room.act(0, room.revision, {type:'pass'});
  assert.equal(room.botRequest(0).memory, null);
});

test('a five-pass redeal clears every seat memory including the last passer', () => {
  const room = new HostSession('방장', undefined, Array(5).fill('recurrent_balanced'));
  room.start();
  room.act(0, room.revision, {type:'pass'});
  for (let i=1;i<5;i++) {
    const request = room.botRequest(i);
    const {memory} = decideTableTurn(request);
    assert.equal(request.memory,null);
    room.runBot({type:'pass'}, i, memory);
  }
  assert.equal(room.round.dealNo,2);
  for (let i=1;i<5;i++) {
    assert.equal(room.botRequest(i).memory,null);
    room.runBot({type:'pass'});
  }
});

test('a substitute reconstructs its own past decisions including the human’s revised contract', () => {
  const room = new HostSession('방장', undefined, Array(5).fill('recurrent_balanced'));
  room.addGuest('guest', '손님');
  room.start();
  const history = [];
  function guest(action) {
    history.push({observation:botObservation(room.round, 1), action});
    room.act(1, room.revision, action);
  }
  room.act(0,room.revision,{type:'pass'});
  guest({type:'bid', suit:'H', points:14});
  for (let i=2;i<5;i++) room.runBot({type:'pass'});
  guest({type:'discard', cards:room.view(1).game.hand.slice(0,3), contract:{suit:'D', points:16}});
  room.removeGuest('guest');
  const request = room.botRequest(28);
  assert.deepEqual(request.memory, replayBalancedMemory(history));
  assert.ok(Array.isArray(request.memory));
  assert.equal(request.view.phase,'friend');
});

test('recurrent seats finish randomized games at every room rule setting', () => {
  let decisions = 0;
  for (let seed = 0; seed < 128; seed++) {
    const seat = seed % 5;
    const rules = {minBid:13 + (seed % 8), allowFirstFriend:Boolean(seed & 8),
      allowFirstJokerCall:Boolean(seed & 16), allowLastJoker:Boolean(seed & 32)};
    let deal, memory;
    const activeModel = (view, rng) => {
      if (deal !== view.dealNo) { deal = view.dealNo; memory = null; }
      const reply = decideTableTurn({modelId:'recurrent_balanced', view, memory, seed:Math.floor(rng() * 2 ** 32)});
      memory = reply.memory;
      return reply.action;
    };
    const policies = Array.from({length:5}, (_, s) => s === seat ? activeModel : (view, rng) => ruleAction('random',view,rng));
    const game = playLiveEpisode({seed:8100000 + seed, firstSeat:(seed + 1) % 5, policies, rules});
    decisions += game.actions;
    assert.equal(game.outcomes.reduce((sum, p) => sum + p.settlement, 0),0);
    assert.ok(game.attackPoints >= 0 && game.attackPoints <= 20);
  }
  assert.ok(decisions >= 50 * 128);
});
