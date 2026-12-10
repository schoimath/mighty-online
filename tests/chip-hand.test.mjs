import test from 'node:test';
import assert from 'node:assert/strict';
import {operateHand} from '../supabase/functions/chip-hand/hand.js';
import {chipHandler, repository} from '../supabase/functions/chip-hand/handler.js';
import {LEGACY_TABLE_SCORING_VERSION, roundScoringVersion, settlements, TABLE_SCORING_VERSION} from '../table-scoring.js';
import {DECK, pointsIn, validateRules} from '../engine.js';
import {rngFor} from '../lab/game.js';
import {createGame} from '../table-deal.js';
import {botTurnDelay, MISDEAL_REVEAL_MS, tableDelay} from '../table-timing.js';

const host = 'b11255ac-bd23-4fd4-af36-aaaaaaaaaaaa';
const guest = 'b11255ac-bd23-4fd4-af36-bbbbbbbbbbbb';
const other = 'b11255ac-bd23-4fd4-af36-dddddddddddd';
const handId = '835d7a38-0db9-4a32-b721-6232d8ca3844';
const game = {handId, host, room:'TABLE2', seats:[host,guest,null,null,null],
  names:['방장','친구','AI 별','AI 구름','AI 바다'], models:Array(5).fill('heuristic'), firstSeat:0};
const withSeats = seats => ({...game,seats,names:game.names.map((name,i)=>seats[i]?name.replace(/^AI /,''):name)});
const at = 1_800_000_000_000;

function table(initialRound) {
  let row = null, charges = 0;
  let operator = {id:host, term:1, credential:'a'.repeat(64), departedSeats:[]};
  let beforeNextSave = null;
  const clone = value => structuredClone(value);
  const grants = new Map();
  async function call(id, op, fields = {}, now = at) {
    const db = {
      ready(hand, room, seat, hash) { grants.set(id,{hand,room,seat,hash}); },
      start(hand, spec, state) {
        if (!row) {
          for (const player of new Set([spec.host,...spec.seats.filter(Boolean)])) {
            assert.deepEqual(grants.get(player),{hand,room:spec.room,seat:spec.seats.indexOf(player),hash:state.manifest});
          }
          // Baseline clock and auction tests start with five ordinary hands.
          state.round = initialRound ? clone(initialRound) :
            createGame({firstSeat:spec.firstSeat, rules:spec.rules, random:rngFor(42)});
          row = {hand, room:spec.room, host:spec.host, seats:spec.seats, revision:0, state:clone(state), settled:false,
            seatBalances:spec.seats.map(id => id === host ? 120 : id === guest ? 300 : null)};
        }
        return clone(row);
      },
      read:() => clone(row),
      async control(hand, proof, update) {
        assert.equal(hand,handId);
        const authorized = proof.legacy ? proof.id === host && operator.id === host :
          proof.id === operator.id && proof.credential === operator.credential && proof.term === operator.term;
        if (!authorized) throw Object.assign(new Error('방장 권한을 확인해 주세요.'), {status:403});
        return {hand:update ? await db.save(update) : clone(row), departedSeats:[...operator.departedSeats]};
      },
      async save(update) {
        if (beforeNextSave) {
          const pending = beforeNextSave;
          beforeNextSave = null;
          await pending();
        }
        if (row.revision === update.revision && !row.settled) {
          row = {...clone(update), revision:row.revision+1, settled:Boolean(update.state.round.result)};
          if (row.settled) {
            const round = row.state.round;
            const deltas = settlements(round.result, round.bid.suit, roundScoringVersion(round));
            row.seatBalances = row.seatBalances.map((balance,i) => balance === null ? null : balance + deltas[i]);
            charges++;
          }
        }
        return clone(row);
      }
    };
    return operateHand({handId, op, ...fields}, id, db, now);
  }
  return {call, row:() => clone(row), charges:() => charges,
    controller(next) { operator = next; },
    beforeNextSave(callback) { beforeNextSave = callback; }};
}

test('the deal number and limit survive new player and spectator reads without lobby standings', async () => {
  for (const series of [{roundNumber:3,roundLimit:10},{roundNumber:20,roundLimit:20},{roundNumber:38,roundLimit:null}]) {
    const t = table(), spec = {...game,series};
    await t.call(host,'ready',spec);
    await t.call(guest,'ready',spec);
    await assert.rejects(t.call(host,'start',{...spec,series:{roundNumber:1,roundLimit:10}}));
    assert.deepEqual((await t.call(host,'start',spec)).series,series);
    assert.deepEqual((await t.call(guest,'view')).series,series);
    assert.deepEqual((await t.call(null,'watch')).series,series);
  }
  for (const series of [null,{roundNumber:1},{roundNumber:11,roundLimit:10},{roundNumber:0,roundLimit:null}]) {
    await assert.rejects(table().call(host,'ready',{...game,series}), /경기 판수/);
  }
});

test('verified seats consent to one match specification and receive separate projections', async () => {
  const t = table();
  await t.call(host,'ready',game);
  await assert.rejects(t.call(guest,'start',game),{status:403});
  await assert.rejects(t.call(null,'ready',game),{status:401});
  await assert.rejects(t.call(other,'ready',game),{status:403});
  await t.call(guest,'ready',game);
  await assert.rejects(t.call(host,'start',{...game, firstSeat:1}));
  const first = await t.call(host,'start',game);
  assert.equal(first.series,undefined);
  assert.equal(first.seat,0);
  assert.equal(first.game.hand.length,10);
  assert.equal(first.publicGame.seat,-1);
  assert.deepEqual(first.publicGame.hand,[]);
  assert.deepEqual(first.seatBalances,[120,300,null,null,null]);
  assert.deepEqual((await t.call(host,'start',game)).game.hand,first.game.hand);
  const second = await t.call(guest,'view');
  assert.ok(second.game.hand.every(c => !first.game.hand.includes(c)));
  assert.equal(second.publicGame,undefined);
  const watcher = await t.call(host,'watch');
  assert.deepEqual(watcher.game.hand,[]);
  assert.equal(watcher.game.selfRole,'spectator');
  assert.deepEqual(watcher.seatBalances,first.seatBalances);
  assert.ok(!JSON.stringify(watcher).includes(host));
  assert.ok(!('state' in watcher) && !('round' in watcher));
  await assert.rejects(t.call(other,'view'),{status:403});
  await assert.rejects(t.call(guest,'act',{revision:0,action:{type:'pass'},seat:0}));
  const played = await t.call(host,'act',{revision:0,action:{type:'bid',points:14,suit:'H'}});
  const retry = await t.call(host,'act',{revision:0,action:{type:'pass'}});
  assert.deepEqual(retry.game.bidHistory,played.game.bidHistory);
  assert.equal(retry.revision,1);
});

test('successive room hosts keep public projections, immutable wallets and only retire former host seats', async () => {
  const t = table(), spec = withSeats([host,guest,other,null,null]);
  for (const player of spec.seats.filter(Boolean)) await t.call(player,'ready',spec);
  await t.call(host,'start',spec);
  const successor = {term:2,credential:'b'.repeat(64)};
  t.controller({...successor,id:guest,departedSeats:[0]});
  for (const [actor,proof] of [[null,successor],[host,successor],[guest,{...successor,term:1}],[guest,{term:2}],[guest,{...successor,credential:'a'.repeat(64)}]]) {
    await assert.rejects(t.call(actor,'room-takeover',proof), {status:403});
  }
  await assert.rejects(t.call(host,'pace',{pace:'fast'}),{status:403});
  const result = await t.call(guest,'room-takeover',{...successor,seat:2,departedSeats:[2]});
  assert.deepEqual(result.bots,[true,false,false,true,true]);
  assert.deepEqual(result.game,result.publicGame);
  assert.deepEqual(result.game.hand,[]);
  assert.equal(result.seat,-1);
  assert.equal((await t.call(guest,'view')).game.hand.length,10);
  assert.equal((await t.call(guest,'room-takeover',successor)).revision,result.revision);
  const observer = {term:3,credential:'c'.repeat(64)};
  t.controller({...observer,id:null,departedSeats:[0,1]});
  await assert.rejects(t.call(guest,'room-pace',{...successor,pace:'fast'}), {status:403});
  assert.deepEqual((await t.call(null,'room-takeover',observer)).bots,[true,true,false,true,true]);
  const fast = await t.call(null,'room-pace',{...observer,pace:'fast'});
  assert.equal(fast.pace,'fast');
  assert.deepEqual(fast.publicGame.hand,[]);
  assert.deepEqual(t.row().seats,spec.seats);
  assert.equal((await t.call(other,'view')).game.hand.length,10);
  assert.equal(t.charges(),0);
});

test('a weak chip seat may bid or pass directly on the ordinary auction turn', async () => {
  // The guest's Joker cancels the diamond ace.
  for (const action of [{type:'bid',points:15,suit:'D'}, {type:'pass'}]) {
    const t = table(createGame({random:rngFor(348)})), spec = {...game, models:Array(5).fill('recurrent_balanced')};
    for (const id of [host,guest]) await t.call(id,'ready',spec);
    await t.call(host,'start',spec);
    await t.call(host,'act',{revision:0,action:{type:'bid',points:14,suit:'H'}},at+1000);
    const prompt = await t.call(guest,'view',{},at+1000);
    assert.ok(prompt.game.hand.includes('DA') && prompt.game.hand.includes('JK') && !prompt.game.hand.includes('SA'));
    assert.equal(prompt.game.choices.misdeal,true);
    assert.equal(prompt.game.misdealPoints,0);
    assert.ok(prompt.game.choices.canPass && prompt.game.choices.bids.length);
    for (const view of [(await t.call(host,'view')).game,(await t.call(null,'watch')).game]) {
      assert.ok(!view.choices.misdeal);
      assert.equal(view.misdealPoints,undefined);
    }
    const next = await t.call(guest,'act',{revision:prompt.revision,action},at+4000);
    assert.equal(next.game.turn,2);
    assert.equal(next.revision,prompt.revision+1);
    assert.deepEqual(next.game.hand,prompt.game.hand);
    assert.equal(next.game.dealNo,prompt.game.dealNo);
    assert.equal(next.game.bidHistory.length,2);
    assert.equal(next.game.bidHistory[1].seat,1);
    assert.equal(t.row().state.history[1].length,1);
    assert.equal(t.row().state.thinkingTime[1],177000);
    assert.equal(t.charges(),0);
  }
});

test('concurrent chip misdeal requests replace only the deal and never settle or advance the match', async () => {
  const t = table(createGame({random:rngFor(5459)})), spec = {...game,series:{roundNumber:4,roundLimit:10}};
  for (const id of [host,guest]) await t.call(id,'ready',spec);
  await t.call(host,'start',spec);
  await t.call(host,'act',{revision:0,action:{type:'bid',points:14,suit:'H'}});
  const prompt = await t.call(guest,'view');
  assert.ok(['SA','DA','JK'].every(card => prompt.game.hand.includes(card)));
  assert.equal(prompt.game.misdealPoints,0);
  const request = {revision:prompt.revision,action:{type:'misdeal',dealNo:prompt.game.dealNo}};
  const redraw = () => t.call(guest,'act',request,at+500);
  t.beforeNextSave(redraw);
  const next = await redraw();
  assert.equal(next.handId,prompt.handId);
  assert.deepEqual(next.series,prompt.series);
  assert.deepEqual(next.seatBalances,prompt.seatBalances);
  assert.equal(next.game.dealNo,prompt.game.dealNo+1);
  assert.equal(next.game.turn,null);
  assert.deepEqual(next.game.bidHistory,[]);
  assert.equal(next.revision,prompt.revision+1);
  assert.equal((await redraw()).revision,next.revision);
  const until = at+500+MISDEAL_REVEAL_MS;
  const event = {dealNo:prompt.game.dealNo,seat:1,points:prompt.game.misdealPoints,hand:prompt.game.hand,
    name:'친구',until};
  for (const view of [next.game, (await t.call(host,'view',{},until-1)).game,
    (await t.call(host,'view',{},until-1)).publicGame, (await t.call(null,'watch',{},until-1)).game]) {
    assert.deepEqual(view.lastMisdeal,event);
    assert.equal(view.misdealRevealPending,true);
    assert.deepEqual(view.hand,[]);
    assert.equal(view.choices.canPass,false);
    assert.equal(view.choices.misdeal,undefined);
    assert.equal(view.misdealPoints,undefined);
  }
  assert.equal(next.turnDeadline,null);
  assert.equal(next.dueAt,until);
  await assert.rejects(t.call(guest,'act',{revision:next.revision,action:{type:'pass'}},until-1), {status:409});
  const open = await t.call(host,'view',{},until);
  assert.equal(open.revision,next.revision);
  assert.equal(open.game.turn,1);
  assert.equal(open.firstSeat,1);
  assert.equal(open.game.hand.length,10);
  assert.deepEqual(open.game.hand,t.row().state.round.hands[0]);
  assert.equal(open.game.lastMisdeal,undefined);
  assert.equal(open.publicGame.lastMisdeal,undefined);
  assert.equal(open.game.choices.canPass,false);
  assert.equal((await t.call(guest,'view',{},until)).game.choices.canPass,true);
  assert.equal((await t.call(null,'watch',{},until)).firstSeat,1);
  assert.equal(open.turnDeadline,until+189_500);
  assert.equal(open.seatTimeBanks[1],179_500);
  assert.equal(open.seatTimeBanks[0],180_000);
  assert.equal(t.charges(),0);
});

test('a previously accepted announcement survives a scoring update while new requests use the current hand', async () => {
  const previous = createGame({random:rngFor(160)}).hands[0];
  assert.ok(previous.includes('SA') && previous.includes('DA') && !previous.includes('JK'));
  const until = at + MISDEAL_REVEAL_MS;
  const event = {seat:0,dealNo:1,name:'방장',hand:previous,points:0,until};
  // The old rules allowed SA and DA together. Seat zero's replacement has SA and S10 without a Joker.
  const round = Object.assign(createGame({random:rngFor(10)}),
    {dealNo:2,misdealCount:1,redealReason:'misdeal',lastMisdeal:event});
  const t = table(round);
  for (const id of [host,guest]) await t.call(id,'ready',game);
  await t.call(host,'start',game);
  for (const [id,op] of [[host,'view'],[null,'watch']]) {
    const hold = await t.call(id,op,{},until-1);
    assert.deepEqual(hold.game.lastMisdeal,event);
    assert.deepEqual(hold.game.hand,[]);
  }
  const next = await t.call(host,'view',{},until);
  assert.ok(next.game.hand.includes('SA') && next.game.hand.includes('S10') && !next.game.hand.includes('JK'));
  assert.equal(next.game.lastMisdeal,undefined);
  assert.equal(next.game.choices.misdeal,undefined);
  await assert.rejects(t.call(host,'act',{revision:next.revision,action:{type:'misdeal',dealNo:2}},until),/딜미스/);
  assert.equal(t.row().revision,next.revision);
});

test('successive chip misdeals give the first packet and first bid to the latest claimant', async test => {
  const seats = [host,guest,other,crypto.randomUUID(),crypto.randomUUID()];
  const spec = {...withSeats(seats),series:{roundNumber:4,roundLimit:10}};
  const t = table(createGame({random:rngFor(348)}));
  for (const id of seats) await t.call(id,'ready',spec);
  await t.call(host,'start',spec);
  let stream;
  test.mock.method(globalThis.crypto,'getRandomValues',buffer => {
    buffer[0] = Math.floor(stream()*2**32);
    return buffer;
  });
  let time = at;
  for (const [claimant,seed] of [[1,348],[2,42]]) {
    const bidder = seats[claimant-1], actor = seats[claimant];
    await t.call(bidder,'act',{revision:t.row().revision,action:{type:'bid',points:20,suit:'H'}},time);
    const before = await t.call(actor,'view',{},time);
    assert.equal(before.game.choices.misdeal,true);
    stream = rngFor(seed);
    const next = await t.call(actor,'act',{revision:before.revision,action:{type:'misdeal',dealNo:before.game.dealNo}},time+400);
    assert.deepEqual(next.game.lastMisdeal.hand,before.game.hand);
    assert.equal(next.game.lastMisdeal.seat,claimant);
    assert.equal(next.turnDeadline,null);
    time += 400+MISDEAL_REVEAL_MS;
    const publicAfter = await t.call(null,'watch',{},time);
    assert.equal(publicAfter.firstSeat,claimant);
    assert.equal(publicAfter.game.turn,claimant);
    assert.equal(publicAfter.game.dealNo,claimant+1);
    assert.equal(publicAfter.game.bid,null);
    assert.deepEqual(publicAfter.game.bidHistory,[]);
    assert.deepEqual(publicAfter.game.hand,[]);
    assert.deepEqual(publicAfter.series,spec.series);
    const packets = createGame({random:rngFor(seed)}).hands;
    for (let offset = 0; offset < 5; offset++) {
      const seat = (claimant+offset)%5;
      const own = await t.call(seats[seat],'view',{},time);
      assert.equal(own.firstSeat,claimant);
      assert.deepEqual(own.game.hand,packets[offset]);
      assert.equal(own.game.choices.canPass,seat === claimant);
    }
    assert.equal(t.charges(),0);
  }
});

test('a timed-out chip decision or a departing player can be handled by the assigned AI', async () => {
  for (const leaving of [false,true]) {
    const t = table(createGame({random:rngFor(1040)}));
    for (const id of [host,guest]) await t.call(id,'ready',game);
    const prompt = await t.call(host,'start',game);
    assert.equal(prompt.game.choices.misdeal,true);
    assert.ok(prompt.game.hand.includes('JK') && !prompt.game.hand.includes('SA'));
    assert.equal(prompt.game.misdealPoints,-1);
    if (leaving) await t.call(host,'leave');
    const after = await t.call(null,'watch',{},t.row().state.dueAt);
    assert.equal(after.game.dealNo,prompt.game.dealNo+1);
    assert.equal(after.game.lastMisdeal.name,leaving ? 'AI 솔' : '방장');
    assert.deepEqual(after.game.lastMisdeal.hand,prompt.game.hand);
    assert.deepEqual(after.game.bidHistory,[]);
    assert.equal(after.bots[0],leaving);
    const {until} = after.game.lastMisdeal;
    const record = t.row().state.gameRecord;
    assert.equal(record.deals.length,2);
    assert.deepEqual(record.deals[0].events, [
      ...(leaving ? [{type:'substitution',seat:0,reason:'left'}] : []),
      {type:'misdeal',seat:0,source:leaving ? 'substitute' : 'timeout'}
    ]);
    assert.deepEqual(record.deals[1].hands,t.row().state.round.hands);
    assert.deepEqual(record.deals[1].kitty,t.row().state.round.kitty);
    if (leaving) {
      const pace = await t.call(host,'pace',{pace:'fast'},until-1);
      assert.equal(pace.dueAt,until);
      assert.equal(t.row().state.dueAt,until + botTurnDelay(t.row().state.round,'fast',{showRedeal:false}));
    } else {
      const departed = await t.call(host,'leave',{},until-1);
      assert.equal(departed.game.lastMisdeal.name,'방장');
      assert.equal(departed.game.lastMisdeal.until,until);
    }
    assert.deepEqual(t.row().seats,game.seats);
    assert.equal(t.charges(),0);
  }
});

test('an unattended chip table waits for the misdeal announcement before continuing its batch', async () => {
  const t = table(createGame({random:rngFor(1040)})), spec = {...game,seats:[host,null,null,null,null]};
  await t.call(host,'ready',spec);
  await t.call(host,'start',spec);
  const left = await t.call(host,'leave',{finishIfAlone:true},at+100);
  const {until} = left.game.lastMisdeal;
  assert.equal(left.game.lastMisdeal.name,'AI 솔');
  assert.ok(until>at+100);
  assert.equal((await t.call(null,'tick',{},until-1)).revision,left.revision);
  assert.deepEqual(t.row().state.round.bidHistory,[]);
  assert.ok((await t.call(null,'tick',{},until)).revision>left.revision);
});

test('a guest behind suited twenty may bid no-trump twenty, pass, or claim an eligible misdeal', async () => {
  for (const action of [{type:'bid',suit:'N',points:20},{type:'pass'},{type:'misdeal',dealNo:1}]) {
    const t = table(createGame({random:rngFor(348)}));
    for (const id of [host,guest]) await t.call(id,'ready',game);
    await t.call(host,'start',game);
    const offer = await t.call(host,'act',{revision:0,action:{type:'bid',points:20,suit:'S'}},at+1000);
    const guestView = (await t.call(guest,'view',{},at+1000)).game;
    assert.equal(offer.game.hand.length,10);
    assert.equal(guestView.turn,1);
    assert.deepEqual(guestView.choices.bids,[{points:20,suit:'N'}]);
    assert.equal(guestView.choices.canPass,true);
    assert.equal(guestView.choices.misdeal,true);
    assert.equal(guestView.misdealPoints,0);
    assert.equal((await t.call(null,'watch',{},at+1000)).game.choices.misdeal,undefined);
    for (const illegal of [{type:'bid',points:20,suit:'H'},{type:'bid',points:19,suit:'N'}]) {
      await assert.rejects(t.call(guest,'act',{revision:offer.revision,action:illegal},at+1000));
      assert.equal(t.row().revision,offer.revision);
    }
    const next = await t.call(guest,'act',{revision:offer.revision,action},at+2000);
    assert.equal(next.revision,offer.revision+1);
    if (action.type === 'bid') {
      assert.equal(next.game.declarer,1);
      assert.equal(next.game.phase,'discard');
      assert.equal(next.game.hand.length,13);
      assert.deepEqual(next.game.bid,{seat:1,points:20,suit:'N'});
      assert.deepEqual(next.game.bidHistory.map(b => b.seat),[0,1]);
    } else if (action.type === 'pass') {
      assert.equal(next.game.turn,2);
      assert.equal(next.game.phase,'bid');
      assert.deepEqual(next.game.bid,{seat:0,points:20,suit:'S'});
      assert.ok(next.game.passed[1]);
    } else {
      assert.equal(next.game.dealNo,2);
      assert.equal(next.game.declarer,null);
      assert.equal(next.game.bid,null);
      assert.deepEqual(next.game.lastMisdeal.hand,guestView.hand);
    }
    assert.equal(t.charges(),0);
  }
});

test('an opening no-trump twenty immediately picks up the kitty before a weak chip guest can act', async () => {
  const t = table(createGame({random:rngFor(348)}));
  for (const id of [host,guest]) await t.call(id,'ready',game);
  await t.call(host,'start',game);
  const won = await t.call(host,'act',{revision:0,action:{type:'bid',points:20,suit:'N'}});
  assert.equal(won.game.declarer,0);
  assert.equal(won.game.phase,'discard');
  assert.equal(won.game.hand.length,13);
  assert.equal(won.game.bidHistory.length,1);
  assert.equal((await t.call(guest,'view')).game.choices.misdeal,undefined);
  await assert.rejects(t.call(guest,'act',{revision:won.revision,action:{type:'misdeal',dealNo:1}}));
  assert.equal(t.row().revision,won.revision);
});

test('an eligible chip guest assisted after timeout or replaced by AI can redeal behind suited twenty', async () => {
  for (const replaced of [false,true]) {
    const t = table(createGame({random:rngFor(348)}));
    for (const id of [host,guest]) await t.call(id,'ready',game);
    await t.call(host,'start',game);
    await t.call(host,'act',{revision:0,action:{type:'bid',points:20,suit:'H'}});
    const hand = (await t.call(guest,'view')).game.hand;
    if (replaced) await t.call(guest,'leave');
    const atTurn = t.row().state.dueAt;
    const next = await t.call(null,'watch',{},atTurn);
    assert.equal(next.game.dealNo,2);
    assert.equal(next.game.lastMisdeal.seat,1);
    assert.deepEqual(next.game.lastMisdeal.hand,hand);
    assert.equal(next.bots[1],replaced);
    const until = next.game.lastMisdeal.until;
    const reopened = await t.call(null,'watch',{},until);
    assert.equal(reopened.game.turn,1);
    assert.equal(reopened.firstSeat,1);
    if (replaced) {
      assert.equal(reopened.turnDeadline,null);
      assert.ok(reopened.dueAt>until);
    } else {
      assert.equal(reopened.turnDeadline,until+10_000);
      assert.equal(reopened.seatTimeBanks[1],0);
    }
    assert.equal(t.charges(),0);
  }
});

test('four actual AI passes award the original suited twenty once and keep the published bid history', async () => {
  const t = table(createGame({random:rngFor(42)})), spec = {...game,seats:[host,null,null,null,null]};
  await t.call(host,'ready',spec);
  await t.call(host,'start',spec);
  const offer = await t.call(host,'act',{revision:0,action:{type:'bid',points:20,suit:'D'}});
  assert.equal(offer.game.phase,'bid');
  for (let seat = 1; seat <= 4; seat++) {
    assert.equal(t.row().state.round.turn,seat);
    await t.call(null,'watch',{},t.row().state.dueAt);
  }
  const won = (await t.call(host,'view')).game;
  assert.equal(won.phase,'discard');
  assert.equal(won.declarer,0);
  assert.equal(won.hand.length,13);
  assert.deepEqual(won.bidHistory.map(b=>[b.seat,b.pass ?? false]),[[0,false],[1,true],[2,true],[3,true],[4,true]]);
});

test('a chip hand commits burial and friend once and only publishes the finished call', async () => {
  const t = table(), seats = [host,guest,other,crypto.randomUUID(),crypto.randomUUID()];
  const spec = {...withSeats(seats), models:seats.map(() => 'recurrent_balanced'), rules:{allowFirstFriend:false}};
  for (const id of seats) await t.call(id,'ready',spec);
  await t.call(host,'start',spec);
  await t.call(host,'act',{revision:0, action:{type:'bid',suit:'H',points:14}});
  for (const id of seats.slice(1)) await t.call(id,'act',{revision:t.row().revision, action:{type:'pass'}});
  const declarer = await t.call(host,'view'), revision = declarer.revision;
  assert.ok(declarer.game.choices.discardFriends.some(f => f.kind === 'none'));
  assert.equal(declarer.publicGame.choices.discardFriends,undefined);
  const cards = declarer.game.hand.slice(0,3), contract = {suit:'D',points:16};
  const before = t.row(), action = {type:'prepare', cards, contract, friend:{kind:'first'}};
  await assert.rejects(t.call(host,'act',{revision,action}),/프렌드/);
  assert.deepEqual(t.row(),before);
  action.friend = {kind:'card',card:before.state.round.hands[1][0]};
  const result = await t.call(host,'act',{revision,action});
  assert.equal(result.revision, revision+1);
  assert.equal(result.game.phase,'play');
  assert.deepEqual(result.publicGame.call,action.friend);
  assert.deepEqual(result.publicGame.discarded,[]);
  assert.equal(result.publicGame.friend,null);
  assert.deepEqual(result.game.discarded,cards);
  assert.deepEqual(result.game.bid,{seat:0,...contract});
  assert.deepEqual(result.seatBalances,declarer.seatBalances);
  const history = t.row().state.history[0];
  assert.deepEqual(history.map(entry => entry.observation.phase),['bid','discard','friend']);
  assert.deepEqual(history.at(-1).observation.hand,result.game.hand);
  assert.equal((await t.call(host,'act',{revision,action})).revision,result.revision);
  assert.deepEqual(t.row().state.history[0],history);
  assert.equal(t.charges(),0);
});

import {withSeenCards} from './setting-history.fixture.mjs';
test('only the declarer receives verified eligibility; a stale or unproven chip claim cannot move or settle the hand', async () => {
  for (const guaranteed of [true,false]) {
    const hands = [['HA','C3'],['JK','C2'],['D4','D2'],['S8','S4'],[guaranteed ? 'D6' : 'SA','D5']];
    const captured = [DECK.filter(c=>pointsIn([c]) && !hands.flat().includes(c)),[],[],[],[]];
    const round = Object.assign(createGame(),{phase:'play',turn:0,declarer:0,trickNo:9,hands,discarded:[],kitty:[],
      bid:{suit:'H',points:14,seat:0},call:{kind:'none'},captured,scores:captured.map(cards=>cards.length)});
    const t = table(withSeenCards(round));
    for (const id of [host,guest]) await t.call(id,'ready',game);
    const view = await t.call(host,'start',game);
    assert.equal(view.game.choices.canDeclareSetting,guaranteed);
    assert.equal(view.game.choices.settingGuaranteed,guaranteed ? true : undefined);
    for (const publicView of [view.publicGame,(await t.call(guest,'view')).game,(await t.call(null,'watch')).game]) {
      assert.equal(publicView.choices.canDeclareSetting,false);
      assert.equal(publicView.choices.settingGuaranteed,undefined);
    }
    assert.equal(view.game.result,null);
    assert.equal(view.game.choices.line,undefined);
    const before = t.row();
    const fake = {type:'claim',success:true,line:[{card:'HA'},{card:'C3'}]};
    await assert.rejects(t.call(guest,'act',{revision:0,action:fake}));
    await assert.rejects(t.call(host,'act',{revision:1,action:fake}),{status:409});
    await assert.rejects(t.call(host,'act',{revision:0,action:fake},view.turnDeadline),{status:409});
    assert.deepEqual(t.row(),before);
    if (guaranteed) {
      const finished = await t.call(host,'act',{revision:0,action:fake});
      const line = [{card:'C3',jokerCall:true},{card:'HA'}];
      assert.deepEqual(finished.game.result.setting.line,line);
      assert.deepEqual((await t.call(null,'watch')).game.result.setting.line,line);
      const retry = await t.call(host,'act',{revision:0,action:fake});
      assert.equal(retry.revision,finished.revision);
      assert.equal(t.charges(),1);
    } else {
      await assert.rejects(t.call(host,'act',{revision:0,action:fake}),{status:409});
      assert.deepEqual(t.row(),before);
      const played = await t.call(host,'act',{revision:0,action:{type:'play',card:'HA'}});
      assert.equal(played.game.trick[0].card,'HA');
      assert.equal(t.charges(),0);
    }
  }
});

test('chip proofs belong to the leader even with identical hands and declarer; only their account can confirm or retry', async () => {
  const hands = [['S4','C2'],['SA','HA'],['H2','D9'],['H3','DK'],['H4','DQ']];
  const captured = [DECK.filter(c => pointsIn([c]) && !hands.flat().includes(c)),[],[],[],[]];
  const round = Object.assign(createGame(),{phase:'play',turn:1,declarer:0,trickNo:9,hands,discarded:[],kitty:[],
    bid:{suit:'N',points:14,seat:0},call:{kind:'none'},captured,scores:captured.map(cards=>cards.length)});
  const action = {type:'claim', claimant:0, line:[{card:'C2'}]};
  for (const turn of [1,0]) {
    const t = table({...round,turn});
    for (const id of [host,guest]) await t.call(id,'ready',game);
    const opening = await t.call(host,'start',game);
    const participant = await t.call(guest,'view');
    const observer = await t.call(null,'watch');
    assert.equal(opening.game.choices.canDeclareSetting,false);
    assert.equal(participant.game.choices.canDeclareSetting,turn === 1);
    for (const view of [opening.publicGame, observer.game]) {
      assert.equal(view.choices.canDeclareSetting,false);
      assert.equal(view.choices.settingGuaranteed,undefined);
      assert.equal(view.result,null);
    }
    await assert.rejects(t.call(host,'act',{revision:0,action}));
    if (turn === 0) {
      assert.equal(t.charges(),0);
      continue;
    }
    const done = await t.call(guest,'act',{revision:0,action});
    assert.equal(done.game.result.setting.claimant,1);
    assert.equal(done.game.result.points,captured[0].length);
    assert.equal(done.game.scores[1],4);
    assert.deepEqual(done.game.result.setting.line.map(p=>p.card).sort(),['HA','SA']);
    const recorded = t.row().state.gameRecord;
    assert.deepEqual(recorded.deals.at(-1).events.at(-1),{type:'claim',seat:1,source:'human'});
    assert.equal(recorded.result.setting.claimant,1);
    assert.deepEqual(recorded.result.setting.line,done.game.result.setting.line);
    assert.deepEqual(recorded.result.deltas,done.deltas);
    assert.deepEqual((await t.call(null,'watch')).game.result.setting,done.game.result.setting);
    assert.equal((await t.call(guest,'act',{revision:0,action})).revision,done.revision);
    await assert.rejects(t.call(host,'act',{revision:0,action}),{status:409});
    assert.equal(t.charges(),1);
  }
});

test('server plays abandoned hands to completion and only its terminal deltas are settled', async () => {
  const t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  const opening = await t.call(host,'start',game);
  // A returning player may still control their seat after a timed-out action.
  const resumed = await t.call(host,'view',{},opening.turnDeadline);
  assert.equal(resumed.game.bidHistory.length,1);
  assert.equal(resumed.seat,0);
  const left = await t.call(host,'leave',{seat:1},opening.turnDeadline+1);
  assert.deepEqual(left.bots,[true,false,true,true,true]);
  assert.deepEqual(left.seatBalances,[null,300,null,null,null]);
  assert.equal(left.seat,-1);
  assert.equal(left.turnDeadline,resumed.turnDeadline);
  assert.equal(left.myDelta,undefined);
  assert.equal(left.mySettlementSeat,undefined);
  assert.equal(left.chipDeltas,undefined);
  assert.deepEqual(left.game.hand,[]);
  await assert.rejects(t.call(host,'act',{revision:left.revision,action:{type:'pass'}}),{status:403});
  for (let i=0; i<100 && !t.row().settled; i++) {
    await t.call(null,'tick',{p_deltas:[500,0,0,0,0]},opening.turnDeadline+(i+1)*180_000);
  }
  const actual=t.row();
  assert.equal(actual.settled,true);
  const result=await t.call(null,'watch');
  assert.deepEqual(result.deltas,settlements(actual.state.round.result,actual.state.round.bid.suit));
  assert.deepEqual(result.seatBalances,[120+result.deltas[0],300+result.deltas[1],null,null,null]);
  assert.equal(result.myDelta,undefined);
  assert.equal(result.mySettlementSeat,undefined);
  const departed = await t.call(host,'view'), timedOut = await t.call(guest,'view');
  assert.equal(departed.seat,-1);
  assert.equal(departed.myDelta,result.deltas[0]);
  assert.equal(departed.mySettlementSeat,0);
  assert.equal(timedOut.myDelta,result.deltas[1]);
  assert.equal(timedOut.mySettlementSeat,1);
  const watching = await t.call(host,'watch');
  assert.equal(watching.myDelta,undefined);
  assert.equal(watching.mySettlementSeat,undefined);
  assert.deepEqual(watching.chipDeltas,result.deltas); // Pre-cap receipt.
  assert.equal(watching.myChipDelta,undefined);
  // A signed seat that handed control to AI still gets its own paid receipt.
  const capped=structuredClone(actual);
  capped.state.chipDeltas=[0,1,-1,0,0];
  const projected=id=>operateHand({handId,op:id?'view':'watch'},id,{read:async()=>capped},at);
  const ownerReceipt=await projected(host),guestReceipt=await projected(guest);
  assert.equal(ownerReceipt.myChipDelta,0);
  assert.equal(ownerReceipt.myDelta,result.deltas[0]);
  assert.equal(guestReceipt.myChipDelta,1);
  assert.deepEqual((await projected(null)).chipDeltas,[0,1,-1,0,0]);
  assert.equal((await projected(null)).myChipDelta,undefined);
  assert.deepEqual(actual.seats,game.seats);
  assert.equal(result.deltas.reduce((a,b)=>a+b,0),0);
  await t.call(null,'tick');
  assert.equal(t.charges(),1);
});

test('finishing, retrying and rereading a no-friend chip hand use the scoring rules of its original deal', async () => {
  for (const legacy of [true,false]) {
    const round = createGame();
    if (legacy) delete round.scoringVersion;
    Object.assign(round, {phase:'play', turn:0, declarer:0, bid:{seat:0,suit:'H',points:15},
      call:{kind:'none'}, friendKnown:true, trickNo:10, scores:[15,5,0,0,0], hands:[['H9'],[],[],[],[]],
      trick:['H3','H4','H5','H6'].map((card,i) => ({seat:i+1,card}))});
    const t = table(round);
    for (const id of [host,guest]) await t.call(id,'ready',game);
    const opening = await t.call(host,'start',game);
    const expectedVersion = legacy ? LEGACY_TABLE_SCORING_VERSION : TABLE_SCORING_VERSION;
    const deltas = legacy ? [32,-8,-8,-8,-8] : [16,-4,-4,-4,-4];
    assert.equal(opening.game.scoringVersion,expectedVersion);
    const attempt = {revision:opening.revision, action:{type:'play', card:'H9'}};
    const finished = await t.call(host,'act',attempt);
    assert.equal(finished.game.result.points,15);
    assert.deepEqual(finished.deltas,deltas);
    assert.deepEqual(finished.seatBalances,[120+deltas[0],300+deltas[1],null,null,null]);
    assert.equal((await t.call(guest,'view')).myDelta,deltas[1]);
    assert.deepEqual((await t.call(host,'act',attempt)).deltas,deltas);
    const watch = await t.call(null,'watch');
    assert.equal(watch.game.scoringVersion,expectedVersion);
    assert.deepEqual(watch.deltas,deltas);
    assert.equal(t.charges(),1);

    // Verify the real adapter sends the same amounts to the chip ledger.
    const db = repository('https://example.invalid','public','service',null,async (url,options) => {
      assert.ok(url.endsWith('/rpc/chips_update_hand'));
      assert.deepEqual(JSON.parse(options.body).p_deltas,deltas);
      return Response.json({});
    });
    await db.save(t.row());
  }
});

test('a spectating host starts only with separate host and actual player consent', async () => {
  const t=table(), spec={...game,seats:[null,guest,null,null,null]};
  await t.call(guest,'ready',spec);
  await assert.rejects(t.call(host,'start',spec));
  assert.equal((await t.call(host,'ready',spec)).seat,-1);
  const result=await t.call(host,'start',spec);
  assert.equal(result.seat,-1);
  assert.deepEqual(result.game,result.publicGame);
  const fast = await t.call(host,'pace',{pace:'fast'},at+300);
  assert.equal(fast.pace,'fast');
  assert.equal(fast.dueAt,at+300+Math.round((result.dueAt-at-300)*0.65));
  assert.equal(fast.seat,-1);
  assert.deepEqual(fast.game.hand,[]);
  await assert.rejects(t.call(host,'ready',{...spec,seats:Array(5).fill(null)}));
});

test('a lone original player can settle a missing room, including after an earlier substitution', async () => {
  for (const alreadyLeft of [false,true]) {
    const t = table(), spec = {...game,seats:[host,null,null,null,null]};
    await t.call(host,'ready',spec);
    await t.call(host,'start',spec);
    if (alreadyLeft) {
      const watching = await t.call(host,'leave');
      assert.equal(watching.bots.every(Boolean),true);
      const tick = await t.call(null,'tick',{},at);
      assert.equal(tick.revision,watching.revision);
      assert.equal(t.row().state.finishUnattended,undefined);
    }
    await assert.rejects(t.call(other,'leave',{finishIfAlone:true}),{status:403});
    const left = await t.call(host,'leave',{finishIfAlone:true});
    assert.equal(left.seat,-1);
    for (let batch=0; batch<32 && !t.row().settled; batch++) await t.call(null,'tick');
    const result = await t.call(host,'view');
    assert.ok(result.game.result);
    assert.equal(result.myDelta,result.deltas[0]);
    assert.equal(result.seatBalances[0],120+result.myDelta);
    assert.deepEqual(t.row().seats,spec.seats);
    await t.call(host,'leave',{finishIfAlone:true});
    await t.call(null,'tick');
    assert.equal(t.charges(),1);
  }
});

test('a departure preserves other human turns and overlapping last departures are recoverable', async () => {
  const t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  await t.call(host,'start',game);
  const guestLeft = () => t.call(guest,'leave',{finishIfAlone:true});
  t.beforeNextSave(async () => {
    const watching = await guestLeft();
    assert.deepEqual(watching.bots,[false,true,true,true,true]);
    assert.equal(watching.dueAt,at+190_000);
    assert.equal(watching.turnDeadline,at+190_000);
    assert.equal(t.row().state.dueAt,at+120_000);
    assert.equal(watching.game.turn,0);
    assert.equal(t.row().state.finishUnattended,undefined);
  });
  await t.call(host,'leave',{finishIfAlone:true});
  for (let batch=0; batch<32 && !t.row().settled; batch++) await t.call(host,'view');
  const result = await t.call(guest,'view');
  assert.ok(result.game.result);
  assert.equal(result.myDelta,result.deltas[1]);
  assert.equal(t.charges(),1);
});

test('a clock tick on a watched all-bot table cannot play ahead of real time', async () => {
  const t = table(), spec = {...game,seats:[host,null,null,null,null]};
  await t.call(host,'ready',spec);
  await t.call(host,'start',spec);
  const watching = await t.call(host,'leave');
  const tick = await t.call(null,'tick',{},watching.dueAt);
  assert.equal(tick.revision,watching.revision+1);
  assert.equal(t.row().state.round.bidHistory.length,1);
  assert.ok(t.row().state.dueAt>watching.dueAt);
  assert.equal((await t.call(null,'tick',{},watching.dueAt)).revision,tick.revision);
});

test('only the host can change pace mid-hand and repeat requests do not restart an AI delay', async () => {
  const t=table(), spec={...game,firstSeat:2};
  for (const id of [host,guest]) await t.call(id,'ready',spec);
  const first = await t.call(host,'start',spec);
  for (const id of [guest,other]) await assert.rejects(t.call(id,'pace',{pace:'fast'}),{status:403});
  await assert.rejects(t.call(null,'pace',{pace:'fast'}),{status:401});
  for (const pace of [undefined,null,'turbo']) await assert.rejects(t.call(host,'pace',{pace}),{status:400});
  const fast = await t.call(host,'pace',{pace:'fast'},at+800);
  assert.equal(fast.revision,first.revision+1);
  assert.equal(fast.dueAt, at+800+650);
  const retry = await t.call(host,'pace',{pace:'fast'},at+1100);
  assert.equal(retry.revision,fast.revision);
  assert.equal(retry.dueAt,fast.dueAt);
  const overdue = await t.call(host,'pace',{pace:'slow'},at+1800);
  assert.equal(overdue.dueAt,fast.dueAt);
  assert.equal((await t.call(null,'watch',{},at+1800)).pace,'slow');
});

test('a host changing pace concurrently with a card preserves the move exactly once', async () => {
  for (const paceWins of [false,true]) {
    const t = table();
    for (const id of [host,guest]) await t.call(id,'ready',game);
    const initial = await t.call(host,'start',game);
    const action = {revision:initial.revision,action:{type:'bid',points:14,suit:'H'}};
    const card = () => t.call(host,'act',action,at+10);
    const setFast = () => t.call(host,'pace',{pace:'fast'},at+10);
    t.beforeNextSave(paceWins ? setFast : card);
    const result = await (paceWins ? card() : setFast());
    assert.equal(result.revision,2);
    assert.equal(result.pace,'fast');
    assert.equal(result.game.bidHistory.length,1);
    assert.equal(result.dueAt,at+10+190_000);
    assert.deepEqual(t.row().state.thinkingTime,[179_990,180_000,0,0,0]);
    await t.call(host,'act',action);
    assert.equal(t.row().revision,2);
    // Further settings changes following a real move may not revive the stale input.
    await t.call(host,'pace',{pace:'slow'});
    const retry = await t.call(host,'act',action);
    assert.equal(retry.revision,3);
    assert.equal(retry.game.bidHistory.length,1);
  }
});

test('table pace binds non-default consent and schedules AI turns, keeping the normal legacy manifest', async () => {
  const spec = {...game, firstSeat:2};
  const oldSpec = {host,room:spec.room,seats:spec.seats,names:spec.names,models:spec.models,
    rules:validateRules(spec.rules),firstSeat:spec.firstSeat};
  delete oldSpec.rules.doubleMisdeal;
  const oldDigest = Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(oldSpec)))).toString('hex');
  for (const [pace,openingMs] of [['slow',2610],['normal',1800],['fast',1170]]) {
    const t = table();
    await t.call(host,'ready',{...spec,pace});
    await t.call(guest,'ready',pace === 'normal' ? spec : {...spec,pace});
    if (pace !== 'normal') await assert.rejects(t.call(host,'start',spec));
    const opening = await t.call(host,'start',{...spec,pace});
    assert.equal(opening.pace,pace);
    assert.equal(opening.dueAt,at+openingMs);
    assert.equal(t.row().state.manifest === oldDigest,pace === 'normal');
    assert.equal((await t.call(guest,'view')).pace,pace);
    assert.equal((await t.call(null,'watch',{},at+openingMs-1)).revision,0);
    assert.equal((await t.call(null,'watch',{},at+openingMs)).revision,1);
  }
  for (const pace of [null,1,'very-fast','constructor']) {
    await assert.rejects(table().call(host,'ready',{...spec,pace}), /진행 속도/);
  }
});

test('human timeouts are independent of pace and old saved games still have normal timing', async () => {
  for (const pace of ['fast','slow']) {
    const t = table(), spec = {...game,pace};
    for (const id of [host,guest]) await t.call(id,'ready',spec);
    const opening = await t.call(host,'start',spec);
    assert.equal(opening.timeBankMs,180_000);
    assert.equal(opening.thinkingDeadline,at+180_000);
    assert.equal(opening.dueAt,at+190_000);
    const legacy = t.row();
    delete legacy.state.autoPlay;
    delete legacy.state.pace;
    delete legacy.state.thinkingTime;
    delete legacy.state.turnDeadline;
    legacy.state.dueAt = at+120_000;
    const view = await operateHand({op:'watch',handId},null,{read:()=>legacy,save:row=>({...row,revision:row.revision+1})},at);
    assert.equal(view.pace,'normal');
    assert.equal(view.autoPlay,true);
    assert.equal(view.timeBankMs,180_000);
    assert.equal(view.thinkingDeadline,at+180_000);
    assert.equal(view.turnDeadline,at+190_000);
    assert.equal(view.dueAt,view.turnDeadline);
  }
  const phases = [
    [{phase:'bid',bidHistory:[],dealNo:2},3150],
    [{phase:'bid',bidHistory:[{}]},1350],
    [{phase:'discard'},1910],
    [{phase:'play',trick:[],trickNo:1},2200],
    [{phase:'play',trick:[],trickNo:2},1050],
    [{phase:'play',trick:[{}],trickNo:2},560]
  ];
  for (const [state,base] of phases) {
    assert.equal(botTurnDelay(state),base);
    assert.equal(botTurnDelay(state,'slow'),Math.round(base*1.45));
    assert.equal(botTurnDelay(state,'fast'),Math.round(base*0.65));
  }
  assert.equal(botTurnDelay(phases[0][0],'fast',{showRedeal:false}),tableDelay(1800,'fast'));
});

test('old offers bind their original consent but all new multiplayer hands run the fixed clock', async () => {
  const t = table(), spec = {...game,autoPlay:false};
  for (const id of [host,guest]) await t.call(id,'ready',spec);
  await assert.rejects(t.call(host,'start',game));
  const opening = await t.call(host,'start',spec);
  assert.equal(opening.autoPlay,true);
  assert.equal(opening.thinkingDeadline,at+180_000);
  assert.equal(opening.turnDeadline,at+190_000);
  assert.deepEqual(opening.seatTimeBanks,[180_000,180_000,null,null,null]);
  for (const value of [null,0,1,'off']) {
    await assert.rejects(t.call(host,'auto-play',{autoPlay:value}),{status:400});
    await assert.rejects(t.call(host,'ready',{...spec,autoPlay:value}),{status:400});
  }
  await assert.rejects(t.call(guest,'auto-play',{autoPlay:true}),{status:403});
  const oldToggle = await t.call(host,'auto-play',{autoPlay:false},at+130_000);
  assert.equal(oldToggle.autoPlay,true);
  assert.equal(oldToggle.revision,opening.revision);
  assert.equal(oldToggle.turnDeadline,opening.turnDeadline);
  assert.deepEqual(oldToggle.seatTimeBanks,[50_000,180_000,null,null,null]);
});

test('each player spends only their own reserve across bidding, declaring and playing', async () => {
  const seats = [host,guest,other,crypto.randomUUID(),crypto.randomUUID()];
  for (const combined of [false,true]) {
    const t = table(), spec = withSeats(seats);
    for (const id of seats) await t.call(id,'ready',spec);
    await t.call(host,'start',spec);
    const act = (id,action,elapsed) => t.call(id,'act',{revision:t.row().revision,action},at+elapsed);
    const guestTurn = await act(host,{type:'bid',points:19,suit:'N'},30_000);
    assert.equal(guestTurn.thinkingDeadline,at+210_000);
    for (let i=1;i<5;i++) await act(seats[i],{type:'pass'},40_000+i*1000);
    const prep = await t.call(host,'view',{},at+44_000);
    assert.equal(prep.game.phase,'discard');
    assert.deepEqual(t.row().state.thinkingTime,[150_000,169_000,179_000,179_000,179_000]);
    assert.equal(prep.thinkingDeadline,at+194_000);
    const cards = prep.game.hand.slice(0,3);
    let play;
    if (combined) {
      play = await act(host,{type:'prepare',cards,contract:prep.game.bid,friend:{kind:'none'}},84_000);
    } else {
      const friend = await act(host,{type:'discard',cards,contract:prep.game.bid},74_000);
      assert.equal(friend.thinkingDeadline,prep.thinkingDeadline);
      play = await act(host,{type:'friend',kind:'none'},84_000);
    }
    assert.equal(play.game.phase,'play');
    assert.equal(play.thinkingDeadline,prep.thinkingDeadline);
    await act(host,{type:'play',...play.game.choices.plays[0]},94_000);
    assert.deepEqual(t.row().state.thinkingTime,[100_000,169_000,179_000,179_000,179_000]);
  }
});

test('a paused pre-update hand resumes its remaining overtime once even across racing reads',async () => {
  const t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  await t.call(host,'start',game);
  let legacy = t.row(), changed=0;
  Object.assign(legacy.state,{autoPlay:false,thinkingTime:[0,143000,0,0,0],pausedOvertimeMs:3000,turnDeadline:null,dueAt:at+120_000});
  const db = {read:()=>structuredClone(legacy),save:row=>{
    if (row.revision===legacy.revision) {legacy={...structuredClone(row),revision:row.revision+1}; changed++;}
    return structuredClone(legacy);
  }};
  const resumed = await Promise.all([at+200_000,at+200_010].map(now=>
    operateHand({op:'view',handId},host,db,now)));
  const due = resumed[0].turnDeadline;
  assert.equal(due,at+203000);
  assert.equal(changed,1);
  for (const view of resumed) {
    assert.equal(view.autoPlay,true);
    assert.equal(view.turnDeadline,due);
    assert.deepEqual(view.seatTimeBanks,[0,143000,null,null,null]);
    assert.equal(view.game.bidHistory.length,0);
  }
  // The old tab may submit the bid with the revision it had while paused.
  const moved=await operateHand({op:'act',handId,revision:0,action:{type:'pass'}},host,db,due-1);
  assert.equal(moved.game.bidHistory.length,1);
  assert.equal(moved.lastTimedAction,null);
  assert.equal(moved.turnDeadline,due-1+153000);
});

test('other departures preserve the current deadline and reserve even when only one human remains', async () => {
  const t = table(), spec = withSeats([host,guest,other,null,null]);
  for (const id of [host,guest,other]) await t.call(id,'ready',spec);
  const opening = await t.call(host,'start',spec);
  const stillTimed = await t.call(other,'leave',{},at+20_000);
  assert.equal(stillTimed.turnDeadline,opening.turnDeadline);
  assert.equal(stillTimed.thinkingDeadline,opening.thinkingDeadline);
  const solo = await t.call(guest,'leave',{},at+35_000);
  assert.equal(solo.turnDeadline,opening.turnDeadline);
  assert.equal(solo.thinkingDeadline,opening.thinkingDeadline);
  assert.deepEqual(solo.seatTimeBanks,[145_000,null,null,null,null]);
  assert.equal(t.row().state.dueAt,at+155_000);
  await t.call(host,'act',{revision:solo.revision,action:{type:'bid',points:14,suit:'H'}},at+100_000);
  assert.equal(t.row().state.thinkingTime[0],80_000);
});

test('an all-pass redeal keeps each reserve within the same scored hand', async () => {
  const seats = [host,guest,other,crypto.randomUUID(),crypto.randomUUID()], t = table();
  const spec = withSeats(seats);
  for (const id of seats) await t.call(id,'ready',spec);
  const opening = await t.call(host,'start',spec);
  let current = opening;
  for (let i=1;i<=5;i++) {
    current = await t.call(seats[current.game.turn],'act',{revision:current.revision,action:{type:'pass'}},at+i*2000);
  }
  assert.equal(current.game.dealNo,opening.game.dealNo+1);
  assert.deepEqual(t.row().state.thinkingTime,Array(5).fill(178_000));
  assert.equal(current.thinkingDeadline,at+188_000);
});

test('a live hand from before time banks existed receives full personal reserves exactly once', async () => {
  const t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  await t.call(host,'start',game);
  let legacy = t.row();
  delete legacy.state.thinkingTime;
  legacy.state.turnDeadline = legacy.state.dueAt = at+10_000;
  const db = {read:() => structuredClone(legacy), save:row => {
    legacy = {...structuredClone(row),revision:row.revision+1};
    return structuredClone(legacy);
  }};
  const resumed = await operateHand({op:'view',handId},host,db,at+12_000);
  assert.equal(resumed.timeBankMs,180_000);
  assert.equal(resumed.turnDeadline,at+202_000);
  assert.equal(resumed.thinkingDeadline,at+192_000);
  assert.deepEqual(resumed.seatTimeBanks,[180_000,180_000,null,null,null]);
  const passed = await operateHand({op:'act',handId,revision:0,action:{type:'pass'}},host,db,at+20_000);
  assert.equal(passed.turnDeadline,at+210_000);
  assert.equal(passed.thinkingDeadline,at+200_000);
  assert.equal(passed.game.turn,1);
  assert.deepEqual(legacy.state.thinkingTime,[172_000,180_000,0,0,0]);
});

test('public seat clocks charge exactly once and a new turn spends only that seat’s reserve', async () => {
  const t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  const opening = await t.call(host,'start',game);
  const watching = await t.call(null,'watch',{},at+25_000);
  assert.deepEqual(watching.seatTimeBanks,[155_000,180_000,null,null,null]);
  assert.equal(watching.revision,opening.revision);
  assert.deepEqual(t.row().state.thinkingTime,[180_000,180_000,0,0,0]);
  const guestTurn=await t.call(host,'act',{revision:0,action:{type:'pass'}},at+30_000);
  assert.deepEqual(guestTurn.seatTimeBanks,[150_000,180_000,null,null,null]);
  const botTurn=await t.call(guest,'act',{revision:guestTurn.revision,action:{type:'pass'}},at+70_000);
  assert.deepEqual(botTurn.seatTimeBanks,[150_000,140_000,null,null,null]);
  assert.equal(botTurn.turnDeadline,null);
});

test('a deprecated room clock request cannot change a turn or override host control authorization', async () => {
  const proof = {term:1,credential:'a'.repeat(64)}, t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  const opening = await t.call(host,'start',game);
  await assert.rejects(t.call(guest,'room-auto-play',{...proof,autoPlay:false}),{status:403});
  const response = await t.call(host,'room-auto-play',{...proof,autoPlay:false},at+300);
  assert.deepEqual(response.game.hand,[]);
  assert.equal(response.revision,0);
  assert.equal(response.turnDeadline,opening.turnDeadline);
  assert.equal(response.autoPlay,true);
  const played = await t.call(host,'act',{revision:0,action:{type:'bid',points:14,suit:'H'}},at+1000);
  const bot = await t.call(guest,'act',{revision:played.revision,action:{type:'pass'}},at+2000);
  const unchanged = await t.call(host,'room-auto-play',{...proof,autoPlay:true},at+2200);
  assert.equal(unchanged.dueAt,bot.dueAt);
  assert.equal(unchanged.turnDeadline,null);
});

test('multiplayer deadline survives reads, invalid input and pace changes; a racing late request plays only once', async () => {
  const t = table();
  for (const id of [host,guest]) await t.call(id,'ready',game);
  const opening = await t.call(host,'start',game);
  const due = opening.turnDeadline;
  assert.equal(opening.serverNow,at);
  assert.equal(opening.lastTimedAction,null);
  await assert.rejects(t.call(host,'act',{revision:0,action:{type:'play'}},due-5),/현재 단계/);
  const fast = await t.call(host,'pace',{pace:'fast'},due-4);
  assert.equal(fast.turnDeadline,due);
  assert.equal((await t.call(host,'view',{},due-1)).game.bidHistory.length,0);
  assert.equal((await t.call(guest,'view',{},due-1)).turnDeadline,due);
  t.beforeNextSave(() => t.call(null,'tick',{},due));
  // The actual expired request is deliberately invalid. It must not be run
  // against the next turn, even when a timer wins the same revision.
  const assisted = await t.call(host,'act',{revision:fast.revision,action:{type:'play'}},due);
  assert.equal(assisted.revision,fast.revision+1);
  assert.deepEqual(assisted.lastTimedAction,{seat:0,revision:assisted.revision});
  assert.equal(assisted.game.bidHistory.length,1);
  assert.equal(assisted.seat,0);
  assert.deepEqual(assisted.bots,opening.bots);
  assert.equal(assisted.thinkingDeadline,due+180_000);
  assert.equal(assisted.turnDeadline,due+190_000);
  assert.equal(assisted.serverNow,due);
  const stale = await t.call(host,'act',{revision:fast.revision,action:{type:'pass'}},due+1);
  assert.deepEqual(stale.lastTimedAction,assisted.lastTimedAction);
  assert.equal(stale.revision,assisted.revision);
  const manual = await t.call(guest,'act',{revision:assisted.revision,action:{type:'pass'}},due+2);
  assert.deepEqual(manual.lastTimedAction,assisted.lastTimedAction);
});

test('timeouts make legal choices at every phase without taking seats, exposing cards or declaring a claim', async () => {
  const t = table(), seats = [host,guest,other,crypto.randomUUID(),crypto.randomUUID()];
  const spec = {...withSeats(seats),models:seats.map(()=>'recurrent_balanced')};
  for (const id of seats) await t.call(id,'ready',spec);
  await t.call(host,'start',spec);
  await t.call(host,'act',{revision:0,action:{type:'bid',points:19,suit:'N'}});
  const phases = new Set();
  const exhausted = new Set();
  for (let i=0;i<60 && !t.row().settled;i++) {
    const {state,revision} = t.row();
    phases.add(state.round.phase);
    const actor = state.round.turn, now = state.dueAt+60_000;
    const next = await t.call(null,'tick',{},now);
    const watching = await t.call(null,'watch',{},now);
    exhausted.add(actor);
    assert.equal(next.revision,revision+1);
    assert.deepEqual(watching.lastTimedAction,{seat:actor,revision:next.revision});
    assert.deepEqual(watching.game.hand,[]);
    assert.deepEqual(watching.bots,[false,false,false,false,false]);
    if (!next.settled) {
      const hasTime = !exhausted.has(watching.game.turn);
      assert.equal(watching.thinkingDeadline,hasTime ? now+180_000 : null);
      assert.equal(watching.turnDeadline,now+(hasTime ? 190_000 : 10_000));
    }
  }
  assert.deepEqual([...phases].sort(),['bid','discard','friend','play']);
  assert.equal(t.charges(),1);
  const result = await t.call(host,'view');
  assert.equal(result.seat,0);
  assert.equal(result.turnDeadline,null);
  assert.equal(result.game.result.setting,undefined);
});

test('the solo bank runs through authenticated reads; its expiry assists once and subsequent turns get ten seconds', async () => {
  const t = table(), spec = {...game,seats:[host,null,null,null,null]};
  await t.call(host,'ready',spec);
  const opening = await t.call(host,'start',spec);
  assert.equal(opening.turnDeadline,at+190_000);
  assert.deepEqual(opening.seatTimeBanks,[180_000,null,null,null,null]);
  assert.equal(t.row().state.dueAt,at+120_000);
  const active = await t.call(host,'view',{},at+90_000);
  assert.equal(active.turnDeadline,opening.turnDeadline);
  assert.deepEqual(active.seatTimeBanks,[90_000,null,null,null,null]);
  assert.equal(active.game.bidHistory.length,0);
  await t.call(null,'tick',{},at+120_000);
  assert.equal(t.row().revision,active.revision);
  t.beforeNextSave(() => t.call(null,'tick',{},opening.turnDeadline));
  const assisted = await t.call(host,'act',{revision:0,action:{type:'play'}},opening.turnDeadline);
  assert.deepEqual(assisted.lastTimedAction,{seat:0,revision:assisted.revision});
  assert.equal(assisted.seat,0);
  assert.equal(assisted.game.bidHistory.length,1);
  assert.deepEqual(assisted.seatTimeBanks,[0,null,null,null,null]);
  let turn = assisted;
  for (let i = 0; i < 70 && turn.game.turn !== 0; i++) turn = await t.call(host,'view',{},turn.dueAt);
  assert.equal(turn.game.turn,0);
  assert.equal(turn.turnDeadline,turn.serverNow+10_000);
  const next = await t.call(host,'view',{},turn.turnDeadline);
  assert.deepEqual(next.lastTimedAction,{seat:0,revision:next.revision});
  assert.equal(next.seat,0);
});

test('spectators cannot renew a missing sole player; AI completes their original hand', async () => {
  const t = table(), spec = {...game,seats:[host,null,null,null,null]};
  await t.call(host,'ready',spec);
  await t.call(host,'start',spec);
  const until = t.row().state.soloPresenceUntil;
  await t.call(null,'watch',{},until-1);
  await t.call(null,'tick',{},until);
  const abandoned = await t.call(host,'view',{},until);
  assert.equal(abandoned.seat,-1);
  assert.equal(abandoned.lastTimedAction,null);
  assert.deepEqual(abandoned.seatTimeBanks,Array(5).fill(null));
  for (let i=1; i<=100 && !t.row().settled; i++) await t.call(null,'tick',{},until+i*60_000);
  const result = await t.call(host,'view');
  assert.equal(result.myDelta,result.deltas[0]);
  assert.equal(t.charges(),1);
});

test('an active legacy solo hand initializes its clock once and keeps remaining reserve', async () => {
  const t = table(), spec = {...game,seats:[host,null,null,null,null]};
  await t.call(host,'ready',spec);
  await t.call(host,'start',spec);
  let old = t.row();
  delete old.state.soloPresenceUntil;
  old.state.turnDeadline = null;
  old.state.thinkingTime[0] = 34_000;
  const db = {read:()=>structuredClone(old),save:row=>{
    if (row.revision===old.revision) old={...structuredClone(row),revision:row.revision+1};
    return structuredClone(old);
  }};
  const read = now => operateHand({op:'view',handId},host,db,now);
  const [first,second] = await Promise.all([read(at+10_000),read(at+12_000)]);
  assert.equal(first.revision,1);
  assert.equal(second.revision,1);
  assert.equal(second.turnDeadline,first.turnDeadline);
  assert.equal(first.turnDeadline,at+54_000);
  assert.deepEqual(second.seatTimeBanks,[32_000,null,null,null,null]);
});

test('HTTP handler authenticates against Auth and keeps its privileged credential out of user requests',async () => {
  const seen=[];
  let confirmed=false;
  const handler=chipHandler({url:'https://example.invalid',publicKey:'public',serviceKey:'private',
    send:async (url, options) => {
      seen.push({url,...options});
      if(url.endsWith('/rest/v1/rpc/mighty_game_session')) return Response.json({id:guest,session_id:host,email:'a@example.invalid',email_confirmed_at:confirmed?'now':null});
      return Response.json(null);
    }});
  const post=(body, token) => handler(new Request('https://edge.invalid', {method:'POST',
    headers:token?{Authorization:'Bearer '+token}:{},body:JSON.stringify(body)}));
  assert.equal((await post({op:'active',userId:host})).status,401);
  assert.equal((await post({op:'active',userId:host},'user')).status,403);
  confirmed=true;
  assert.deepEqual(await (await post({op:'active',userId:host},'user')).json(),{handId:null});
  assert.equal(seen.at(-1).headers.Authorization,'Bearer user');
  assert.equal(seen.at(-1).headers.apikey,'public');
  assert.equal((await post({op:'view',handId},'user')).status,404);
  assert.ok(seen.at(-1).url.endsWith('/mighty_session_hand_rpc'));
  assert.deepEqual(JSON.parse(seen.at(-1).body),{p_actor:guest,p_session:host,p_operation:'chips_read_hand',p_args:{p_hand:handId}});
  assert.equal((await post({op:'watch',handId})).status,404);
  assert.equal(seen.at(-1).headers.apikey,'private');
});
