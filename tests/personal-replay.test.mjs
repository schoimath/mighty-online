import test from 'node:test';
import assert from 'node:assert/strict';
import {legalPlays} from '../engine.js';
import {createGame, applyAction, getView, getSpectatorView, concealNextDeal, resolveSetting} from '../table-deal.js';
import {analyzeSetting} from '../table-claim.js';
import {jokerWasPlayed} from '../table-joker.js';
import {rngFor} from '../lab/game.js';
import {appendPersonalReplay, personalReplayStep, personalReplayKey} from '../personal-replay.js';

const id = '690484aa-0e7a-4907-adb6-3090717c4e48';
const names=['나','들','강','호수','바다'];
function fixture(me = 0, seed = 3) {
  const g = createGame({random:rngFor(seed)}); let rev=0;
  function read() {
    const game = getView(g,me);
    game.jokerPlayed = jokerWasPlayed(g);
    if (game.phase==='discard' && game.declarer===me) game.incomingCards=g.knownKitty.slice();
    return {handId:id,revision:rev,seat:me,names,firstSeat:g.firstSeat,game};
  }
  function act(a) { applyAction(g,g.turn,a,rngFor(4)); rev++; }
  function play() { act({type:'play',...legalPlays(g,g.hands[g.turn])[0]}); }
  return {g,read,act,play};
}

test('the complete online hand retains only the seat projection, including exact won cards at each move',()=>{
  for (const me of [0,2]) {
    const {g,read,act,play}=fixture(me); let r=null;
    const capture=()=>{
      const input=read(); r=appendPersonalReplay(r,input,5000+input.revision);
      assert.equal(appendPersonalReplay(r,input),r);
      const s=personalReplayStep(r,r.steps.length-1,{showAll:true});
      assert.deepEqual(s.hands[me],g.hands[me]);
      for(let i=0;i<5;i++) {
        if(i!==me) assert.equal(s.hands[i],null);
        assert.deepEqual(s.captured[i],i===g.declarer || (g.friendKnown && i===g.friend) ? null : g.captured[i]);
      }
      assert.deepEqual(s.counts,g.hands.map(h=>h.length));
      return s;
    };
    capture(); act({type:'bid',points:20,suit:'N'}); capture();
    const buried=g.hands[0].slice(0,3), friend=g.hands[2].at(-1);
    act({type:'prepare',cards:buried,friend:{kind:'card',card:friend}}); capture();
    while(g.phase==='play') {play();capture();}
    assert.equal(r.status,'complete'); assert.equal(r.partial,false);
    assert.equal(r.steps.filter(s=>s.event.type==='play').length,50);
    assert.deepEqual(r.steps.map(s=>s.event.type).slice(0,4),['deal','bid','discard','friend']);
    const reveal=r.steps.findIndex(s=>s.event.type==='play' && s.event.card===friend);
    assert.equal(r.steps[reveal-1].publicFriendKnown,false);assert.equal(r.steps[reveal].publicFriendKnown,true);
    if (me===2) assert.equal(r.steps[reveal-1].friend,me);
    assert.deepEqual(r.steps.at(-1).result,g.result);
    assert.equal(r.steps.at(-1).kitty?.length ?? 0,me===0 ? 3 : 0);
    assert.deepEqual(r.steps.at(-1).discarded,me===0 ? buried : null);
    if(me!==0) assert.equal('cards' in r.steps.find(s=>s.event.type==='discard').event,false);
    assert.equal(r.steps.filter(s=>s.winner!==null).length,10);
  }
});

test('only authenticated seat projections are recordable and extra private/transport payloads are never copied',()=>{
  const {g,read}=fixture(2), input=read(), me=input.seat;
  const tainted=structuredClone(input);
  const secret='NEVER-SAVE-THIS';
  Object.assign(tainted,{publicGame:{hands:[secret]},room:secret,playCursor:secret,seatBalances:[951753]});
  Object.assign(tainted.game,{hands:[secret],knownKitty:[secret],buried:[secret],choices:{secret},incomingCards:['SA','SK','SQ'],discarded:['HQ']});
  const r=appendPersonalReplay(null,tainted,1);
  assert.ok(r);assert.equal(r.steps[0].kitty,null);assert.equal(r.steps[0].discarded,null);
  assert.ok(!JSON.stringify(r).includes(secret));assert.ok(!JSON.stringify(r).includes('951753'));
  assert.equal(appendPersonalReplay(null,{...input,seat:-1,game:getSpectatorView(g)}),null);
  assert.equal(appendPersonalReplay(null,{...input,seat:1}),null);
  assert.equal(appendPersonalReplay(r,{...input,seat:-1}),r);
  assert.equal(appendPersonalReplay(r,{...input,handId:'690484aa-0e7a-4907-adb6-3090717c4e49'}),r);
  assert.equal(personalReplayKey(r),id+':'+me);
  const local=personalReplayStep(r,0); local.hands[me].pop();
  assert.equal(r.steps[0].hands[me].length,10);
});

test('repeated bidders keep their order, and multiple tricks between polls do not lose individual plays',()=>{
  const {g,read,act,play}=fixture(2);let r=appendPersonalReplay(null,read());
  for(const a of [{type:'bid',suit:'C',points:14},{type:'bid',suit:'D',points:15},{type:'pass'},{type:'pass'},
    {type:'pass'},{type:'bid',suit:'N',points:15},{type:'pass'}]) act(a);
  r=appendPersonalReplay(r,read());
  assert.deepEqual(r.steps.slice(1).map(s=>s.event.seat),[0,1,2,3,4,0,1]);
  act({type:'prepare',cards:g.hands[0].slice(0,3),friend:{kind:'first'}});
  r=appendPersonalReplay(r,read());
  const old=JSON.stringify(r);for(let i=0;i<12;i++)play();
  const input={...read(),recentTricks:g.playedTricks};
  const next=appendPersonalReplay(JSON.parse(old),input);
  assert.equal(next.partial,false); assert.deepEqual(next.steps.slice(0,r.steps.length),r.steps);
  assert.deepEqual(next.steps.filter(s=>s.event.type==='play').map(s=>s.event.card),
    [...g.playedTricks.flatMap(t=>t.cards),...g.trick].map(m=>m.card));
  assert.equal(appendPersonalReplay(next,input),next);
  assert.equal(appendPersonalReplay(next,{...input,revision:1}),next);
});

test('a reconnection across unknown tricks records a gap and the public suffix without fabricated plays',()=>{
  const {g,read,act,play}=fixture(0);
  let r=appendPersonalReplay(null,read());act({type:'bid',suit:'N',points:20});r=appendPersonalReplay(r,read());
  act({type:'prepare',cards:g.hands[0].slice(0,3),friend:{kind:'none'}});r=appendPersonalReplay(r,read());
  for(let i=0;i<26;i++)play();
  const b=read();r=appendPersonalReplay(r,{...b,recentTricks:g.playedTricks.slice(-2)});
  assert.equal(r.partial,true);const snap=r.steps.at(-1);assert.equal(snap.event.type,'snapshot');
  assert.equal(r.steps.some(s=>s.event.type==='play'),false);
  assert.deepEqual(snap.event.observedTricks.map(t=>t.number),[4,5]); assert.deepEqual(snap.table,g.trick);
  assert.deepEqual(snap.hands[0],g.hands[0]);
  const nr=appendPersonalReplay(r,b);assert.equal(nr,r);
  play(); r=appendPersonalReplay(r,read());assert.equal(r.steps.at(-1).event.type,'play');
  assert.deepEqual(r.steps.at(-1).table,g.trick);
});

test('joining in the middle, first seeing a result, and a same-revision redeal curtain are handled honestly',()=>{
  const {g,read,act,play}=fixture(2);
  let prev=appendPersonalReplay(null,read());
  const g2={...read(),revision:3,game:{...read().game,dealNo:2,redealReason:'misdeal',lastMisdeal:{dealNo:1,seat:1,points:-1,hand:['SECRET']}}};
  const reveal=appendPersonalReplay(prev,{...g2,game:concealNextDeal(g2.game)});
  assert.equal(reveal.steps.at(-1).event.type,'misdeal');assert.ok(!JSON.stringify(reveal).includes('SECRET'));
  assert.equal(appendPersonalReplay(reveal,{...g2,game:concealNextDeal(g2.game)}),reveal);
  const unmasked=appendPersonalReplay(reveal,g2);
  assert.equal(unmasked.steps.at(-1).dealNo,2);assert.equal(unmasked.steps.at(-1).event.type,'deal');
  assert.equal(appendPersonalReplay(unmasked,{...g2,game:concealNextDeal(g2.game)}),unmasked);
  act({type:'bid',points:20,suit:'N'});act({type:'prepare',cards:g.hands[0].slice(0,3),friend:{kind:'none'}});
  for(let i=0;i<8;i++)play();
  const late=appendPersonalReplay(null,read());assert.equal(late.steps[0].event.type,'snapshot');
  assert.equal(late.partial,true);assert.ok(late.steps[0].event.observedBids.length);
  while(g.phase==='play')play();
  const finished=appendPersonalReplay(null,read());assert.equal(finished.status,'complete');
  assert.deepEqual(finished.steps.at(-1).result,g.result);
  assert.equal(finished.steps.filter(s=>s.event.type==='play').length,0);
});

test('only a genuine ten-card public misdeal hand during reveal is retained, never the replacement hand',()=>{
  const {read,g}=fixture(2);
  const original=appendPersonalReplay(null,read());
  const m={dealNo:1,seat:0,points:0,hand:g.hands[0],unknown:'PRIVATE'};
  const receipt=(revealing=true,hand=m.hand)=>({...read(),revision:4,game:{...read().game,dealNo:2,redealReason:'misdeal',
    lastMisdeal:{...m,hand},...(revealing ? {hand:[],misdealRevealPending:true,turn:null}:{})}});
  const r=appendPersonalReplay(original,receipt());
  assert.deepEqual(r.steps.at(-1).event.hand,m.hand);assert.equal(r.steps.at(-1).hands[0],null);
  assert.equal(JSON.stringify(r).includes('PRIVATE'),false);
  for (const input of [receipt(false),receipt(true,Array(10).fill('H2')),receipt(true,[...m.hand,'bad'])])
    assert.equal(appendPersonalReplay(original,input).steps.find(s=>s.event.type==='misdeal').event.hand,undefined);
});

test('a real setting keeps unplayed cards on the personal board and never invents more tricks',()=>{
  for (let seed=1;seed<101;seed++) {
    const {g,read,act,play}=fixture(2,seed);
    let r=appendPersonalReplay(null,read());act({type:'bid',suit:'N',points:20});r=appendPersonalReplay(r,read());
    act({type:'prepare',cards:g.hands[0].slice(0,3),friend:{kind:'none'}});r=appendPersonalReplay(r,read());
    while(g.trickNo<9) {play();r=appendPersonalReplay(r,read());}
    if(g.turn===g.declarer)continue;
    const verdict=analyzeSetting(g); if(!verdict.success)continue;
    const before=g.hands[2].slice();resolveSetting(g,g.turn,verdict);
    r=appendPersonalReplay(r,{...read(),revision:r.revision+1});
    const claim=r.steps.at(-2);assert.equal(r.status,'complete');assert.equal(r.partial,false);
    assert.equal(claim.event.type,'claim');assert.deepEqual(claim.event.line,verdict.line);assert.deepEqual(claim.table,[]);
    assert.deepEqual(claim.hands,[null,null,before,null,null]);assert.deepEqual(r.steps.at(-1).hands,claim.hands);
    assert.deepEqual(r.steps.at(-1).result,g.result);assert.equal(r.steps.filter(s=>s.event.type==='play').length,40);
    return;
  }
  assert.fail('expected a proven sweep');
});

test('the fifth all-pass and malformed or stale receipts leave an accurate sequence',()=>{
  const {g,read,act}=fixture(2); let r=appendPersonalReplay(null,read());
  for(let n=0;n<5;n++) {act({type:'pass'});r=appendPersonalReplay(r,read());}
  assert.deepEqual(r.steps.filter(s=>s.event.type==='pass').map(s=>s.event.seat),[0,1,2,3,4]);
  assert.equal(r.steps.at(-1).event.reason,'allPass');assert.equal(r.steps.at(-1).dealNo,2);assert.equal(r.partial,false);
  const current=read(), fake={...current,game:{...current.game,phase:'result',result:{won:true,points:20,target:10,declarer:0}}};
  assert.equal(appendPersonalReplay(r,{...fake,revision:r.revision+1}),r);
  act({type:'bid',points:20,suit:'N'});
  assert.equal(appendPersonalReplay(r,{...read(),revision:current.revision}),r);
});
