import assert from 'node:assert/strict';
import test from 'node:test';
import {practiceReviewMarkup, reviewTimeline, reviewAuctionCalls} from '../practice-review-ui.js';

const record={names:['첫째','둘째','<셋째>','넷째','다섯째']};
const state=(event,overrides={})=>({seat:2,phase:'bid',dealNo:1,trickNo:1,turn:0,event,
  bid:null,declarer:null,call:null,friend:null,friendKnown:false,table:[],
  hands:[null,null,['D2'],null,null],counts:[10,10,10,10,10],captured:[[],[],[],[],[]],kitty:null,discarded:null,
  winner:null,trickPoints:null,jokerPlayed:false,result:null,...overrides});
const first=state({type:'deal',firstSeat:3});
test('a damaged saved replay cannot open a misleading partial auction',()=>{
  for(const invalid of [null, [first,null], [first,{}]]) assert.deepEqual(reviewTimeline(invalid),[]);
});
const bid=(seat,suit,points)=>({seat,suit,points});
const h=bid(3,'H',14), n=bid(0,'N',14), d=bid(3,'D',16);
const steps=[first,state({type:'bid',...h},{bid:h}),state({type:'pass',seat:4},{bid:h}),
  state({type:'bid',...n},{bid:n}),state({type:'bid',...d},{bid:d}),
  state({type:'misdeal',seat:1},{bid:d}),state({type:'deal',firstSeat:1},{dealNo:2})];
const htmlAt=(timeline,i,source=record)=>practiceReviewMarkup(timeline[i],source,false,reviewAuctionCalls(timeline,i));
const badges=html=>[...html.matchAll(/<div class="g-auction-call g-played-(\d)([^"]*)" data-bid-seat="(\d)" aria-label="([^"]*)"/g)]
  .map(([,offset,classes,seat,label])=>({offset:Number(offset),classes,seat:Number(seat),label}));
test('the first deal marks only the first bidder and backward navigation never reveals a later call',()=>{
  const firstBadges=badges(htmlAt(steps,0));
  assert.equal(firstBadges.length,1);
  assert.equal(firstBadges[0].offset,1);assert.equal(firstBadges[0].seat,3);
  assert.match(firstBadges[0].label,/넷째 · 첫 입찰/);
  assert.doesNotMatch(htmlAt(steps,0),/14점|16점/);
  assert.deepEqual(badges(htmlAt(steps,1)).map(c=>c.seat),[3]);
  assert.match(badges(htmlAt(steps,1))[0].label,/1번째 입찰 · 넷째 · 하트 14점/);
  assert.equal(badges(htmlAt(steps,6)).length,1);assert.equal(badges(htmlAt(steps,6))[0].seat,1);
  assert.doesNotMatch(htmlAt(steps,6),/하트 14점|16점|패스</);
});
test('latest calls appear at the card positions, new and leading seats are distinct, and rebids replace the earlier value',()=>{
  let list=badges(htmlAt(steps,2));
  assert.match(list.find(c=>c.seat===3).classes,/g-call-leader/);
  assert.match(list.find(c=>c.seat===4).classes,/g-call-new/);
  assert.match(list.find(c=>c.seat===4).label,/2번째 입찰 · 다섯째 · 패스/);
  assert.ok(!list.find(c=>c.seat===3).classes.includes('g-call-new'));
  list=badges(htmlAt(steps,4));
  assert.equal(list.length,3);
  assert.match(list.find(c=>c.seat===3).label,/4번째 입찰.*16점/);
  assert.match(list.find(c=>c.seat===0).label,/3번째 입찰.*14점/);
  assert.doesNotMatch(htmlAt(steps,4),/하트 14점/);
  const played=state({type:'play',seat:2,card:'D2'},{phase:'play',table:[{seat:2,card:'D2'}]});
  assert.deepEqual(badges(htmlAt([...steps,played],steps.length)),[]);
});
test('partial receipts can replay the received calls without showing later private or public facts',()=>{
  const snapshot=state({type:'snapshot',observedBids:[{type:'bid',...h},{type:'pass',seat:4}]},{
    phase:'play',declarer:3,bid:h,turn:1,friend:2,friendKnown:true,kitty:['SA'],discarded:['HA'],
    hands:[null,null,['JK'],null,null],table:[{seat:3,card:'CA'}]});
  const partial=reviewTimeline([snapshot]);
  assert.equal(partial.length,3);assert.deepEqual(partial.at(-1),snapshot);
  for (const frame of partial.slice(0,2)) {
    assert.equal(frame.friend,null); assert.equal(frame.kitty,null);assert.equal(frame.discarded,null);
    assert.ok(frame.hands.every(x=>x===null));assert.deepEqual(frame.table,[]);
  }
  const court={kind:'official-public',names:['플레이어 1','AI B','플레이어 3','플레이어 4','플레이어 5'],winnerNames:['비공개 미래 이름']};
  assert.match(badges(htmlAt(partial,0,court))[0].label,/플레이어 4 · 하트 14점/);
  assert.doesNotMatch(htmlAt(partial,0,court),/내 손패|비공개 미래 이름|바닥패|묻은 패/);
  assert.equal(reviewTimeline([first,snapshot]).length,2);
});
