import test from 'node:test';
import assert from 'node:assert/strict';
import {tablePresence,settledWithoutChips,bustNotice} from '../table-presence.js';

test('only input extends a visit, including after suspension; each visit expires once',()=>{
  let now=1, pending,expired=[];
  const p=tablePresence(k=>expired.push(k),{now:()=>now,later:fn=>(pending=fn),cancel:()=>{}});
  p.sync(0); now+=170000;p.sync(0);p.input();const marker=p.marker();
  now+=10000;pending();p.sync(0);assert.equal(marker,p.marker());assert.deepEqual(expired,[]);
  now+=170000;p.input();p.check();assert.deepEqual(expired,[0]);
  p.sync(null);now+=400000;p.input();p.check();assert.equal(p.marker(),null);
  p.sync(1);now+=180000;p.check();assert.deepEqual(expired,[0,1]);
});
test('only a settled participant with a known nonpositive balance leaves for lack of chips',()=>{
  const d={game:{result:{}},seat:2,seatBalances:[4,null,-15,0,100]};
  assert.equal(settledWithoutChips(d),true);
  assert.equal(settledWithoutChips({...d,seat:0}),false);
  assert.equal(settledWithoutChips({...d,seat:3}),true);
  assert.equal(settledWithoutChips({...d,seat:-1}),false);
  assert.equal(settledWithoutChips({...d,game:{}}),false);
  assert.equal(settledWithoutChips({...d,seat:1}),false);
  assert.equal(settledWithoutChips({...d,seat:-1,mySettlementSeat:2}),true);
  assert.match(bustNotice({myDelta:-16,myChipDelta:-1}),/-16점, 칩 증감 -1칩/);
});
