import test from 'node:test';
import assert from 'node:assert/strict';
import {DECK, cardPoints, legalPlays, pointsIn} from '../engine.js';
import {applyAction, createGame, resolveSetting} from '../table-deal.js';
import {analyzeSetting} from '../table-claim.js';
import {startPracticeReplay, recordPracticeTurn, practiceReplayStep} from '../practice-replay.js';
import {HostSession} from '../session.js';
import {rngFor} from '../lab/game.js';

const names = ['나', '달', '별', '구름', '바다'];
function recorder(round, seat = 0) {
  const record = startPracticeReplay(round, seat, names);
  function apply(action) {
    const actor = round.turn;
    applyAction(round, actor, action, rngFor(209+round.dealNo));
    recordPracticeTurn(record, round, actor, action);
  }
  function complete(inspect=()=>false) {
    while (round.phase === 'play' && !inspect()) {
      const moves = legalPlays(round,round.hands[round.turn]);
      const move = moves.find(m => m.jokerCall || m.suit) ?? moves[0];
      apply({type:'play',...move});
    }
  }
  return {record, apply, complete};
}
const steps = (record, showAll=false) => record.steps.map((_, i) => practiceReplayStep(record,i,{showAll}));

test('rewinding restores the exact won honors and the public pile visibility at that turn', () => {
  const g=createGame({random:rngFor(3)}), {record,apply}=recorder(g,2);
  apply({type:'bid',suit:'N',points:20});
  const buried=g.hands[0].slice(0,3), called=g.hands[2].at(-1);
  apply({type:'discard',cards:buried});
  apply({type:'friend',kind:'card',card:called});
  while(g.phase==='play') apply({type:'play',...legalPlays(g,g.hands[g.turn])[0]});

  const all=steps(record,true), mine=steps(record), piles=Array.from({length:5},()=>[]);
  let joker=false;
  for(let i=0;i<all.length;i++) {
    const s=all[i];
    if(s.event.type==='play') {
      joker ||= s.event.card==='JK';
      if(s.winner!==null) piles[s.winner].push(...s.table.map(m=>m.card).filter(cardPoints));
    }
    assert.equal(s.jokerPlayed,joker);
    assert.deepEqual(s.captured,piles);
    assert.deepEqual(mine[i].captured,piles.map((p,seat) =>
      seat===s.declarer || (mine[i].publicFriendKnown && seat===s.friend) ? null : p));
  }
  const reveal=all.findIndex(s=>s.event.type==='play' && s.event.card===called);
  const before=practiceReplayStep(record,reveal-1);
  assert.equal(before.friend,2); assert.equal(before.publicFriendKnown,false);
  assert.ok(before.captured[2].length>0);
  assert.equal(mine[reveal].captured[2],null);
  assert.deepEqual(practiceReplayStep(record,reveal,{showAll:true}).captured[2],before.captured[2]);
  before.captured[2].pop();
  assert.deepEqual(practiceReplayStep(record,reveal-1).captured[2],all[reveal-1].captured[2]);
  assert.ok(pointsIn(buried)>0);
  assert.equal(piles.flat().length+pointsIn(buried),20);
  assert.ok(buried.every(c=>!piles.flat().includes(c)));
});

test('practice review projects only the knowledge available at each turn, through all fifty plays', () => {
  const g = createGame({random:rngFor(24), rules:{allowLastJoker:true,allowFirstJokerCall:true}});
  const {record, apply, complete} = recorder(g, 1);
  assert.equal(practiceReplayStep(record, 0, {showAll:true}), null);
  apply({type:'bid',suit:'N',points:20});
  const buried = g.hands[0].slice(0,3), friendCard = g.hands[2][0];
  assert.throws(() => apply({type:'prepare', cards:buried, friend:{kind:'seat',seat:3}}));
  assert.equal(record.steps.length,2);
  apply({type:'prepare', cards:buried, friend:{kind:'card',card:friendCard}});
  complete();
  const mine = steps(record), all = steps(record,true);
  assert.deepEqual(mine.slice(0,5).map(s=>s.event.type), ['deal','bid','discard','friend','play']);
  assert.equal(all[2].phase,'friend'); assert.equal(all[2].call,null); assert.equal(all[3].friend,2);
  assert.ok(mine.every(s => s.kitty === null && s.discarded === null && s.hands.every((v,i) => i===1 ? Array.isArray(v) : v===null)));
  assert.equal(mine[2].event.cards,undefined);
  assert.deepEqual(all[2].event.cards,buried);
  assert.equal(mine[3].friend,null);
  const reveal = mine.findIndex(s => s.event.type==='play' && s.event.card===friendCard);
  assert.ok(reveal>=4); assert.equal(mine[reveal-1].friendKnown,false); assert.equal(mine[reveal].friend,2);
  for (const [seat,holds] of [[0,false],[2,true]]) {
    const r = {...record,seat}, local = steps(r);
    assert.equal(local[0].kitty,null);
    assert.deepEqual(local[1].kitty,seat===0 ? g.knownKitty : null);
    assert.deepEqual(local[2].discarded,seat===0 ? buried : null);
    assert.equal(local[3].friendKnown,holds);
    assert.equal(local[3].publicFriendKnown,false);
  }
  const moves = mine.filter(s=>s.event.type==='play');
  assert.equal(moves.length,50);
  for (const [i,step] of moves.entries()) {
    const trick = g.playedTricks[Math.floor(i/5)];
    assert.equal(step.trickNo,trick.number);
    assert.deepEqual(step.table,trick.cards.slice(0,1+(i%5)));
    assert.equal(step.winner,(i%5===4) ? trick.winner : null);
    assert.equal(step.event.card,trick.cards[i%5].card);
    assert.equal(step.event.suit,trick.cards[i%5].suit);
    assert.equal(step.event.jokerCall,trick.cards[i%5].jokerCall);
  }
  assert.deepEqual(mine.at(-1).result,g.result);
  all[0].hands[0].length=0;
  assert.equal(practiceReplayStep(record,0,{showAll:true}).hands[0].length,10);
  assert.equal(practiceReplayStep(record,-1),null);
});

test('a misdeal and a fifth pass each finish the old auction before revealing the new deal', () => {
  const low = ['S2','S3','S4','S5','S6','S7','S8','S9','C2','D2'];
  const rest = DECK.filter(c => !low.includes(c));
  const hands=[low,...Array.from({length:4},(_,i)=>rest.slice(i*10,i*10+10))];
  const g=Object.assign(createGame({random:rngFor(7)}), {hands,kitty:rest.slice(40)});
  const {record,apply,complete}=recorder(g,3), shown=[...g.hands[0]];
  apply({type:'misdeal',dealNo:1});
  for(let i=0;i<5;i++) apply({type:'pass'});
  apply({type:'bid',suit:'N',points:20});
  apply({type:'discard',cards:g.hands[g.declarer].slice(0,3)});
  apply({type:'friend',kind:'first'}); complete();
  const replay=steps(record);
  assert.deepEqual(replay.slice(0,9).map(s=>[s.dealNo,s.event.type]),[
    [1,'deal'],[1,'misdeal'],[2,'deal'],...[0,1,2,3,4].map(()=>[2,'pass']),[3,'deal']]);
  assert.deepEqual(replay[1].event.hand,shown);
  assert.notDeepEqual(replay[1].hands[3],replay[2].hands[3]);
  assert.equal(replay[2].event.reason,'misdeal'); assert.equal(replay[8].event.reason,'allPass');
  for (const dealt of replay.filter(s=>s.event.type==='deal')) {
    assert.deepEqual(dealt.captured,[[],[],[],[],[]]);
    assert.equal(dealt.jokerPlayed,false);
  }
  const declared=replay.findIndex(s=>s.event.type==='friend');
  const all = steps(record,true);
  assert.equal(all[declared].friendKnown,false); assert.equal(all[declared+5].friendKnown,true);
});

test('a proven claim keeps the real unplayed hands and never adds fictional plays', () => {
  // Find a genuine non-declarer claim while traversing fixed complete deals.
  for(let seed=1; seed<=100; seed++) {
    const g=createGame({random:rngFor(seed)}), {record,apply,complete}=recorder(g);
    apply({type:'bid',suit:'N',points:20});
    apply({type:'discard',cards:g.hands[0].slice(0,3)}); apply({type:'friend',kind:'none'});
    let unplayed;
    complete(()=>{
      if(g.trickNo!==9 || g.trick.length || g.turn===g.declarer) return false;
      const proof=analyzeSetting(g); if(!proof.success) return false;
      const seat=g.turn; unplayed=structuredClone(g.hands);
      resolveSetting(g,seat,proof);
      recordPracticeTurn(record,g,seat,{type:'claim'});
      return true;
    });
    if(!unplayed) continue;
    const all=steps(record,true), claim=all.at(-2);
    assert.deepEqual(claim.hands,unplayed); assert.deepEqual(all.at(-1).hands,unplayed);
    assert.equal(claim.event.type,'claim'); assert.equal(claim.event.seat,g.result.setting.claimant);
    assert.deepEqual(claim.event.line,g.result.setting.line);
    const prior=all.at(-3), captured=structuredClone(prior.captured);
    captured[claim.event.seat].push(...unplayed.flat().filter(cardPoints));
    assert.deepEqual(claim.captured,captured);
    assert.deepEqual(all.at(-1).captured,captured);
    assert.equal(captured.flat().length+pointsIn(g.discarded),20);
    assert.deepEqual(steps(record).at(-1).captured[claim.event.seat],captured[claim.event.seat]);
    assert.equal(all.filter(s=>s.event.type==='play').length,40);
    assert.deepEqual(claim.table,[]); assert.deepEqual(all.at(-1).result,g.result);
    return;
  }
  assert.fail('test fixtures did not reach a proven claim');
});

test('only finished solo practice can open its own detached record, and the next hand starts fresh', () => {
  function finish(room) {
    const send = a => room.botTurn ? room.runBot(a) : room.act(room.round.turn,room.revision,a);
    room.start();
    assert.equal(room.hasCompletedPracticeReplay,false); assert.equal(room.completedPracticeReplay(),null);
    assert.throws(()=>send({type:'bid',points:42,suit:'N'}));
    send({type:'bid',points:20,suit:'N'});
    send({type:'prepare',cards:room.round.hands[room.round.declarer].slice(0,3),friend:{kind:'none'}});
    while(!room.round.result) send({type:'play',...legalPlays(room.round,room.round.hands[room.round.turn])[0]});
  }
  const room=new HostSession('나',undefined,undefined,null,{practiceReplay:true});
  finish(room); assert.equal(room.hasCompletedPracticeReplay,true);
  const record=room.completedPracticeReplay(); assert.equal(record.steps.length,55);
  assert.equal('steps' in room.hostView(),false); assert.equal('steps' in room.hostView().game,false);
  record.steps.length=0; assert.equal(room.completedPracticeReplay().steps.length,55);
  room.start(); assert.equal(room.completedPracticeReplay(),null);
  const ordinary=new HostSession('방장'); finish(ordinary); assert.equal(ordinary.completedPracticeReplay(),null);
  const network=new HostSession('방장',undefined,undefined,null,{practiceReplay:true});
  network.addGuest('peer','다른 사람'); finish(network); assert.equal(network.completedPracticeReplay(),null);
});
