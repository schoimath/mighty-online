import test from 'node:test';
import assert from 'node:assert/strict';
import {createPersonalReplayRecorder} from '../personal-replay-recorder.js';
import {createGame,applyAction,getView} from '../table-deal.js';
import {practiceReviewMarkup} from '../practice-review-ui.js';

const handId='00000000-0000-4000-8000-000000000123';
function receipts() {
  const game=createGame({firstSeat:0});
  const observe=revision => ({handId,revision,seat:1,firstSeat:0,game:getView(game,1)});
  const a=observe(0); applyAction(game,0,{type:'bid',points:14,suit:'H'});
  return [a,observe(1)];
}
test('receipts from a reconnected reader follow any unfinished save, under the original account',async()=>{
  const [a,b]=receipts(), saved=[]; let release, user='one', gets=0;
  const io=new Promise(r=>{release=r;});
  const record=createPersonalReplayRecorder({
    get:async()=>{gets++;await io;return null;},
    save:async(owner,item)=>{saved.push([owner,item]);return {persisted:true};}
  },()=>user);
  record.accept('one',a); record.accept('one',b); record.accept('one',b);
  user='two'; record.forget(); record.accept('one',b); record.accept(null,b);
  record.accept('two',{...b,seat:-1}); record.accept('two',{...b,seat:2});
  release(); await record.flush();
  assert.equal(gets,1);
  assert.deepEqual(saved.map(([owner,r])=>[owner,r.revision]),[['one',0],['one',1]]);
  assert.deepEqual(saved.at(-1)[1].steps.map(s=>s.event.type),['deal','bid']);
});
test('a reload extends the existing device draft and a storage warning appears only once',async()=>{
  const [a,b]=receipts(); let disk=null,warnings=0;
  const store={get:async()=>structuredClone(disk),save:async(_,v)=>{disk=v;return {persisted:false,temporary:true};}};
  let tab=createPersonalReplayRecorder(store,()=>'one',()=>warnings++);
  await tab.accept('one',a);
  tab=createPersonalReplayRecorder(store,()=>'one',()=>warnings++);
  await tab.accept('one',b);
  await tab.accept('one',b);
  assert.equal(disk.steps.length,2); assert.equal(warnings,2);
});
test('a gap shows received public moves and prior calls without adding a hidden hand',()=>{
  const step={phase:'play',dealNo:1,seat:1,counts:[4,4,4,4,4],hands:[null,['H2'],null,null,null],
    table:[{seat:3,card:'C2'}],captured:[null,[],[],[],[]],bid:{seat:0,suit:'N',points:15},declarer:0,
    trickNo:7,event:{type:'snapshot',observedBids:[{type:'pass',seat:1}],observedTricks:[
      {number:6,winner:2,cards:[{seat:0,card:'C3',jokerCall:true},{seat:1,card:'JK'}]}]}};
  const html=practiceReviewMarkup(step,{names:['가','나','다','라','마']},false);
  assert.match(html,/6트릭/); assert.match(html,/다 획득/); assert.match(html,/나 패스/);
  assert.match(html,/data-play-seat="3"/); assert.match(html,/조커콜/); assert.doesNotMatch(html,/다른 자리의 손패/);
});
