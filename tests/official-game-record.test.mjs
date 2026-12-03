import test from 'node:test';
import assert from 'node:assert/strict';
import {DECK} from '../engine.js';
import {applyAction, createGame, getView} from '../table-deal.js';
import {settlements} from '../table-scoring.js';
import {operateHand, publicHandReceipt, startPublicLobbyHand} from '../supabase/functions/chip-hand/hand.js';

const ids = Array.from({length:5}, () => crypto.randomUUID()), room = 'MIGHTY';
const at = 1_800_000_000_000;
function fixture({old=false} = {}) {
  const handId = crypto.randomUUID(), spec = {handId,room,host:ids[0],seats:ids,
    names:ids.map((_,i) => '별명'+i),models:ids.map(()=>'heuristic'),firstSeat:3};
  let row;
  const db = {
    start(hand, spec, state) {
      if (old) delete state.gameRecord;
      row ??= structuredClone({hand, room, host:spec.host, seats:spec.seats, revision:0, state, settled:false});
      return structuredClone(row);
    },
    read() { return structuredClone(row); },
    save(next) {
      if (!row.settled && next.revision === row.revision) {
        row = structuredClone({...next,revision:row.revision+1,settled:Boolean(next.state.round.result)});
      }
      return structuredClone(row);
    },
  };
  return {spec, start:()=>startPublicLobbyHand(spec,db,at), row:()=>db.read(),
    read:(op, seat) => operateHand({op, handId},ids[seat],db,at),
    oldWriterPass() { applyAction(row.state.round,row.state.round.turn,{type:'pass'}); row.revision++; },
    act:(action, revision=row.revision, seat=row.state.round.turn) =>
      operateHand({op:'act', handId, revision, action},ids[seat],db,at),
  };
}

test('a settled internal record preserves every board and replays all accepted decisions exactly', async () => {
  const t = fixture(), result = await t.start(), initial = t.row().state.gameRecord;
  assert.deepEqual(initial.deals[0].hands, t.row().state.round.hands);
  assert.deepEqual(initial.deals[0].kitty, t.row().state.round.kitty);
  assert.equal(initial.deals[0].firstSeat,3);
  assert.ok(!JSON.stringify(result).includes('gameRecord'));
  assert.equal(initial.seats.length,5);
  assert.deepEqual(initial.rules,t.row().state.round.rules);
  assert.equal(initial.complete,false);
  await t.start(); // ambiguous start retry returns the original hand, not a second deal
  assert.deepEqual(t.row().state.gameRecord,initial);
  await assert.rejects(t.act({type:'bid',suit:'H',points:2}));
  assert.deepEqual(t.row().state.gameRecord,initial);
  await Promise.all([t.act({type:'pass'}),t.act({type:'pass'})]);
  for (let i=0;i<4;i++) await t.act({type:'pass'});
  const next = t.row().state, deal = next.gameRecord.deals[1];
  assert.deepEqual(next.gameRecord.deals[0].events.map(x=>x.seat),[3,4,0,1,2]);
  assert.deepEqual(deal.hands,next.round.hands);
  assert.deepEqual(deal.kitty,next.round.kitty);
  assert.equal(deal.firstSeat,4);
  await t.act({type:'bid',suit:'N',points:20,comment:'RAW-CLIENT-DATA'});
  const declarer = t.row().state.round;
  const choice = {type:'prepare',cards:declarer.hands[4].slice(0,3),contract:{suit:'N',points:20},friend:{kind:'first'}};
  await t.act(choice);
  while (!t.row().settled) {
    const round = t.row().state.round, moves = getView(round,round.turn).choices.plays;
    await t.act({type:'play',...(moves.find(m=>m.jokerCall || m.suit) ?? moves[0]),email:'RAW-CLIENT-DATA'});
  }
  const {gameRecord:record,round:final} = t.row().state;
  assert.deepEqual(record.deals[0].hands,initial.deals[0].hands);
  const scored = record.deals[1];
  assert.equal(scored.events.filter(e=>e.type==='play').length,50);
  assert.deepEqual(scored.events.slice(0,3).map(e=>e.type),['bid','discard','friend']);
  assert.ok(scored.events.every(e=>e.source==='human'));
  const sim = createGame({rules:record.rules,firstSeat:scored.firstSeat});
  Object.assign(sim, {dealNo:scored.dealNo,hands:structuredClone(scored.hands),kitty:[...scored.kitty]});
  for (const event of scored.events) applyAction(sim,event.seat,event);
  assert.deepEqual(sim.playedTricks,final.playedTricks);
  assert.deepEqual(sim.result,final.result);
  assert.deepEqual(record.result.scores,sim.scores);
  assert.equal(record.complete,true);
  assert.deepEqual(record.result.deltas,settlements(sim.result,sim.bid.suit,record.scoring));
  assert.equal(new Set(scored.hands.flat().concat(scored.kitty)).size,DECK.length);
  const encoded = JSON.stringify(record);
  for (const value of [...ids,...t.spec.names,room,t.spec.handId,'RAW-CLIENT-DATA','seatBalances','chat']) {
    assert.ok(!encoded.includes(value),value);
  }
  for (const receipt of [await t.read('view',0),await t.read('view',4),await t.read('watch'),await t.read('tick'),
    publicHandReceipt(t.row(),at)]) {
    assert.doesNotMatch(JSON.stringify(receipt),/"(?:gameRecord|deals|kitty|hands)"\s*:/);
  }
});

test('a move committed by an old deployment cannot produce a supposedly complete replay', async () => {
  const t = fixture();
  await t.start();
  t.oldWriterPass();
  await t.act({type:'bid',suit:'N',points:20});
  await t.act({type:'prepare',cards:t.row().state.round.hands[4].slice(0,3),friend:{kind:'none'}});
  while (!t.row().settled) {
    const r = t.row().state.round;
    await t.act({type:'play',...getView(r,r.turn).choices.plays[0]});
  }
  const record=t.row().state.gameRecord;
  assert.ok(record.result);
  assert.equal(record.complete,false);
  assert.equal(record.missingActions,true);
});

test('hands opened before recording never acquire a misleading partial record', async () => {
  const t = fixture({old:true});
  await t.start();
  await t.act({type:'bid',suit:'N',points:20});
  await t.act({type:'prepare',cards:t.row().state.round.hands[3].slice(0,3),friend:{kind:'none'}});
  while (!t.row().settled) {
    const r = t.row().state.round;
    await t.act({type:'play',...getView(r,r.turn).choices.plays[0]});
  }
  assert.equal(t.row().state.gameRecord,undefined);
});
