import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DECK,pointsIn,sortHand,legalPlays} from '../engine.js';
import {applyAction,createGame,resolveSetting} from '../table-deal.js';
import {analyzeSetting} from '../table-claim.js';
import {rngFor} from '../lab/game.js';
import {beginGameRecord,recordAcceptedMove,recordSubstitution} from '../supabase/functions/chip-hand/game-record.js';
import {replayProjection} from '../supabase/functions/replay-vault/projection.js';
import {practiceReviewMarkup} from '../practice-review-ui.js';
import {vaultHandler} from '../supabase/functions/replay-vault/handler.js';

function archive({replace=false,redeal=false,misdeal=false,doubleMisdeal=true,claim=false,seat=0,seed=5}={}) {
  const round=createGame({firstSeat:0,random:rngFor(seed),rules:{doubleMisdeal}}), bots=[false,true,false,true,true];
  if(misdeal) {
    const deck=[...DECK].sort((a,b)=>Number(!!pointsIn([a])||a==='JK')-Number(!!pointsIn([b])||b==='JK'));
    round.hands=bots.map((_,i)=>sortHand(deck.slice(i*10,i*10+10)));round.kitty=deck.slice(50);
  }
  const state={round,bots,gameRecord:beginGameRecord(round,bots,bots.map(()=>null))};
  state.gameRecord.seats[1].nickname='메밀';
  function act(a,proof) {
    const actor=round.turn,old=round.dealNo;
    if(proof)resolveSetting(round,actor,proof);else applyAction(round,actor,a,rngFor(19));
    recordAcceptedMove(state,old,actor,a.type,bots[actor]?'ai':'human');
  }
  if(redeal)for(let i=0;i<5;i++)act({type:'pass'});
  if(misdeal)act({type:'misdeal',dealNo:round.dealNo});
  act({type:'bid',suit:'N',points:20});
  act({type:'prepare',cards:round.hands[round.declarer].slice(0,3),friend:{kind:'card',card:round.hands[(round.declarer+2)%5].at(-1)}});
  if(replace){bots[seat]=true;recordSubstitution(state,seat,'private-controller-marker');}
  while(!round.result) {
    const proof=claim && round.trickNo>=7 && round.trickNo<=9 && !round.trick.length && analyzeSetting(round,round.turn);
    if(proof?.success){act({type:'claim'},proof);break;}
    act({type:'play',...legalPlays(round,round.hands[round.turn])[0]});
  }
  const record=state.gameRecord;assert.equal(record.complete,true);
  return {record,seat,finishedAt:'2026-12-05T06:00:00.000Z',handId:randomUUID(),humanSeats:[true,false,true,false,false],
    names:['SECRET1','untitled','SECRET3','AI 달','AI 해']};
}
test('serialized public archives omit every private hand, human identifier and early friend, preserving public actions and real AI names',()=>{
  const input=archive({redeal:true,seat:2}), entryId=randomUUID();
  const pub=replayProjection(input,{publicOnly:true,entryId}), str=JSON.stringify(pub);
  assert.equal(pub.kind,'official-public');assert.equal(pub.entryId,entryId);assert.ok(!str.includes(input.handId));
  assert.deepEqual(pub.names,['플레이어 1','AI 메밀','플레이어 3','AI 달','AI 해']);
  assert.doesNotMatch(str,/SECRET|private-controller-marker/);
  assert.equal(pub.steps.at(-1).result.points,input.record.result.points);
  assert.equal(pub.steps.filter(s=>s.event.type==='play').length,50);
  assert.equal(pub.steps.filter(s=>s.event.type==='deal').length,2);
  for(const s of pub.steps){
    assert.ok(s.hands.every(x=>x===null));assert.equal(s.kitty,null);assert.equal(s.discarded,null);
    assert.equal(s.event.cards,undefined);assert.equal(s.event.hand,undefined);
    if(!s.publicFriendKnown){assert.equal(s.friend,null);assert.equal(s.friendKnown,false);}
  }
  const mine=replayProjection(input);
  assert.equal(mine.steps[0].hands[2].length,10);
  for(const s of mine.steps){assert.ok(s.hands.every((x,i)=>i===2||x===null));if(s.declarer!==2)assert.equal(s.kitty,null);}
  const master=replayProjection({...input,seat:input.record.result.declarer});
  assert.equal(master.steps.at(-1).kitty.length,3);
});
test('on giving a seat to an AI, its former owner only receives public future frames',()=>{
  const input=archive({replace:true}), mine=replayProjection(input);
  assert.equal(mine.steps[0].hands[0].length,10);
  const plays=mine.steps.filter(s=>s.event.type==='play');
  assert.equal(plays.length,50);
  for(const s of plays){assert.deepEqual(s.hands,[null,null,null,null,null]);assert.equal(s.kitty,null);assert.equal(s.discarded,null);}
});
test('archives that predate the misdeal option keep their original settlement after an actual declared redeal',()=>{
  const legacy=archive({misdeal:true,doubleMisdeal:false});
  delete legacy.record.rules.doubleMisdeal;
  const old=replayProjection(legacy);
  assert.equal(old.steps.filter(s=>s.event.type==='misdeal').length,1);
  assert.equal(old.steps.at(-1).result.misdealDoubles,undefined);
  const modern=archive({misdeal:true,doubleMisdeal:true});
  const live=replayProjection(modern);
  assert.equal(live.steps.at(-1).result.misdealDoubles,1);
  assert.deepEqual(modern.record.result.deltas,legacy.record.result.deltas.map(n=>2*n));
  modern.record.result.misdealDoubles=3;
  assert.throws(()=>replayProjection(modern),/archive_unavailable/);
  legacy.record.result.deltas[0]+=1;
  assert.throws(()=>replayProjection(legacy),/archive_unavailable/);
});
test('the public winner name list is separate from early frames; losers, emails and UUID-shaped names never appear',()=>{
  const a=archive({seat:2}), result=a.record.result;
  const names=['WIN0','noAIName','WIN2','omit3','omit4'];
  const pub=replayProjection({...a,winnerNames:names},{publicOnly:true,entryId:randomUUID()});
  assert.equal(pub.seat,0);assert.ok(pub.steps.every(s=>s.seat===0));
  assert.ok(!JSON.stringify(pub.steps).includes('WIN'));
  assert.deepEqual(pub.winnerNames,names.map((n,i)=>a.humanSeats[i]&&result.won===(i===result.declarer||i===result.friend)?n:null));
  assert.ok(!JSON.stringify(pub).includes('noAIName'));
  const bad=replayProjection({...a,winnerNames:[a.handId,'unused','mail@example.invalid','unused','unused']},
    {publicOnly:true,entryId:randomUUID()});
  assert.ok(!JSON.stringify(bad).includes(a.handId));assert.ok(!JSON.stringify(bad).includes('mail@example.invalid'));
});
test('recorded sweep claims retain the declared line without manufacturing unplayed tricks',()=>{
  let found;
  for(let seed=1;seed<=30&&!found;seed++){const input=archive({claim:true,seed});if(input.record.result.setting)found=input;}
  assert.ok(found);
  const deal=found.record.deals.at(-1);
  // Reconstruct from the archived deal and public plays, independent of the projection.
  const expected=structuredClone(deal.hands);
  const d=found.record.result.declarer;
  expected[d].push(...deal.kitty);
  for(const e of deal.events) {
    for(const c of e.type==='discard' ? e.cards : e.type==='play' ? [e.card] : []) {
      const at=expected[e.seat].indexOf(c);assert.notEqual(at,-1);expected[e.seat].splice(at,1);
    }
  }
  assert.ok(!found.record.result.setting.settingHands);
  for(const publicOnly of [false,true]){
    const out=replayProjection(found,{publicOnly,entryId:randomUUID()});
    assert.deepEqual(out.steps.find(s=>s.event.type==='claim').event.line,found.record.result.setting.line);
    for(const step of out.steps) {
      if(['claim','result'].includes(step.event.type)) {
        assert.deepEqual(step.settingHands.map(h=>[...h].sort()),expected.map(h=>[...h].sort()));
        for(const s of [0,1,2,3,4])assert.ok(practiceReviewMarkup(step,out,false).includes('data-setting-seat="'+s+'"'));
      } else {
        assert.ok(!('settingHands' in step));
      }
      if(publicOnly){assert.ok(step.hands.every(h=>h===null));assert.equal(step.kitty,null);assert.equal(step.discarded,null);}
    }
    assert.ok(out.steps.filter(s=>s.event.type==='play').length<50);
  }
});
test('Edge returns only a projection, ignores spoofed account/seat, and fails closed on corrupt or missing archives',async()=>{
  const input=archive(), uid=randomUUID(), entryId=randomUUID(), sentinel='RAW_DATA_MUST_STAY_PRIVATE';
  input.record.sentinel=sentinel; const post=(payload,token)=>new Request('https://local.invalid',{method:'POST',
    headers:token?{authorization:token}:{},body:JSON.stringify(payload)});
  let expected,received;
  const handler=vaultHandler({url:'https://offline.invalid',publicKey:'test',serviceKey:'sb_secret_mock',send:async(url,options)=>{
    if(url.endsWith('/rest/v1/rpc/mighty_game_session'))return Response.json({id:uid,email:'test@example.invalid',email_confirmed_at:'ok'});
    received=JSON.parse(options.body);
    assert.equal(options.headers.apikey,'sb_secret_mock');return Response.json(expected);
  }});
  expected=input;
  const publicRes=await handler(post({op:'public-replay',entryId,seat:4,p_user:'intruder'}));
  assert.equal(publicRes.status,200);const pub=await publicRes.text();
  assert.ok(!pub.includes(sentinel)&&!pub.includes(uid)&&!pub.includes(input.handId)&&!pub.includes('SECRET'));
  assert.equal(received.p_user,null);assert.equal(received.p_hand,null);
  const own=await handler(post({op:'replay',handId:input.handId,seat:4,p_user:'intruder'},'Bearer fixture'));
  assert.equal(own.status,200);assert.equal((await own.json()).record.seat,0);assert.equal(received.p_user,uid);
  assert.equal((await handler(post({op:'replay',handId:input.handId}))).status,401);
  expected={...input,record:{...input.record,complete:false}};
  assert.equal((await handler(post({op:'public-replay',entryId}))).status,404);
  expected={failure:'bookmark_limit'};assert.equal((await handler(post({op:'save',handId:input.handId},'Bearer fixture'))).status,409);
});
