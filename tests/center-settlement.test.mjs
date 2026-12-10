import assert from 'node:assert/strict';
import test from 'node:test';
import {TABLE_SCORING_VERSION} from '../table-scoring.js';
globalThis.window = {matchMedia:()=>({matches:false})};
globalThis.document = {addEventListener(){}};
const {resultCenterMarkup,personalSettlementMarkup} = await import('../game-ui.js');

function result(seat, points=20, target=16, friend=null, suit='N') {
  return {phase:'result', seat, bid:{suit,points:target}, scoringVersion:TABLE_SCORING_VERSION,
    result:{won:points>=target, declarer:0, friend, target, points}};
}
test('the center shows the individual hand payout before the cumulative score',()=>{
  const view=result(0);
  const options={scoreboard:{members:[{id:'me',seat:0,total:144}]}};
  const center=resultCenterMarkup(view,options,'run');
  assert.match(center,/승리 <b>\+160점<\/b>/);
  assert.doesNotMatch(center,/144점/);
  assert.match(resultCenterMarkup({...view,seat:1},options,'run'),/패배 <b>-40점<\/b>/);
});
test('ordinary hands, setbacks, zero and the final hand all have a personal score',()=>{
  assert.match(resultCenterMarkup(result(1,15,14,1,'D'),{}),/승리 <b>\+3점/);
  assert.match(resultCenterMarkup(result(0,13,14,1,'C'),{}),/패배 <b>-2점/);
  assert.match(resultCenterMarkup(result(1,13,13,1,'S'),{scoreboard:{complete:true}}),/승리 <b>0점/);
});
test('server settlement follows the original account seat and spectators do not receive a personal verdict',()=>{
  const view=result(-1);
  assert.match(resultCenterMarkup(view,{settlementSeat:2,chipDelta:-40} ),/패배 <b>-40점/);
  assert.match(resultCenterMarkup(view,{settlementSeat:0,handDeltas:[160,-40,-40,-40,-40]}),/승리 <b>\+160점/);
  assert.doesNotMatch(resultCenterMarkup(view,{chipDelta:160}),/내 정산|160점/);
});
test('capped chips and game points are displayed separately, including zero transfers',()=>{
  const view=result(-1);
  assert.match(resultCenterMarkup(view,{settlementSeat:0,scoreDelta:160,chipDelta:1}),/승리 <b>\+160점/);
  assert.match(personalSettlementMarkup(160,1,'주공 ×4'),/내 칩 증감[\s\S]*<strong>\+1<\/strong><span>칩/);
  assert.match(personalSettlementMarkup(-40,0,'야당'),/data-sign="0"[\s\S]*<strong>0<\/strong><span>칩/);
  assert.match(personalSettlementMarkup(160,null,'주공'),/내 정산[\s\S]*<strong>\+160<\/strong><span>점/);
});
