import assert from 'node:assert/strict';
import test from 'node:test';
import {practiceReviewMarkup} from '../practice-review-ui.js';

const record = {names:['<주공>', '나', '친구', '다음', '끝']};
const step = {seat:1, phase:'play', dealNo:1, hands:[null,['H2'],null,null,null], counts:[2,1,2,2,2],
  table:[], winner:null, kitty:null, discarded:null, declarer:0, bid:{seat:0,suit:'H',points:17},
  captured:[null,[],['DQ'],['C10'],[]], friendKnown:false, friend:null, call:{kind:'card',card:'SA'}};

test('personal practice review only renders projected cards and safely displays player names', () => {
  const html = practiceReviewMarkup({...step,event:{type:'discard',seat:0,contract:step.bid}},record,false);
  assert.equal((html.match(/class="g-hand-card /g)||[]).length,1);
  assert.match(html,/내 손패/);
  assert.match(html,/g-seat-0[^"]*" data-seat="1"/);
  assert.match(html,/g-seat-4[^"]*" data-seat="0"/);
  assert.match(html,/g-card-face g-face-H/);
  assert.match(html,/&lt;주공&gt;/);
  assert.doesNotMatch(html,/<주공>|바닥패|묻은 패|다른 자리의 손패|data-do=|<button/);
});

test('review identifies demanded suit, joker calls, trick winner and captured points', () => {
  const table = [{seat:0,card:'C3',jokerCall:true},{seat:1,card:'JK'},{seat:2,card:'C7'},
    {seat:3,card:'CQ'},{seat:4,card:'CA'}];
  const html = practiceReviewMarkup({...step,event:{type:'play',...table[4]},table,winner:4,trickPoints:2},record,false);
  assert.match(html,/조커콜/);
  assert.match(html,/트릭 승자 · 끝 · 2점 획득/);
  assert.match(html,/g-trick-winner" data-seat="4"/);
  assert.match(html,/g-played-4" data-play-seat="0"/);
  assert.match(html,/g-played-0" data-play-seat="1"/);
  assert.equal((html.match(/g-on-table/g)||[]).length,5);
  const called = {seat:0,card:'JK',suit:'S'};
  const led = practiceReviewMarkup({...step,event:{type:'play',...called},table:[called]},record,false);
  assert.match(led,/요구/);
});

test('a claim shows only the declared line and does not render it as played tricks', () => {
  const html = practiceReviewMarkup({...step,event:{type:'claim',seat:2,line:[{card:'C3',jokerCall:true},{card:'SA'}]}},record,false);
  assert.match(html,/친구 · 세팅 선언/);
  assert.match(html,/선언자의 남은 카드 순서/);
  assert.match(html,/조커콜/);
  assert.doesNotMatch(html,/data-play-seat=|트릭 승자/);
});

test('each seat uses the same visible or covered point piles as its projected moment', () => {
  const play = {type:'play',seat:1,card:'H2'};
  const mid = {...step,event:play,table:[play],friendKnown:true,friend:1};
  // The friend knows their own role. Their pile is still face up to the table.
  const mine = practiceReviewMarkup({...mid,captured:[null,['CJ'],['DQ'],[],[]]},record,false);
  assert.match(mine,/data-score-seat="0"><span class="g-score-covered"/);
  assert.match(mine,/data-score-seat="1"><strong[^>]*>1점<\/strong><span[^>]*data-score-card="CJ"/);
  assert.match(mine,/data-score-card="DQ"/);
  assert.doesNotMatch(mine,/data-score-card="HA"|data-review-hand-seat/);
  const revealed = practiceReviewMarkup({...mid,captured:[null,null,['DQ'],[],[]]},record,false);
  assert.match(revealed,/data-score-seat="1"><span class="g-score-covered"/);
  assert.doesNotMatch(revealed,/data-score-card="CJ"/);
  const all = practiceReviewMarkup({...mid,captured:[['HA'],['CJ'],['DQ'],[],[]],hands:[['H8'],['H2'],['C5'],['S4'],['S8']]},record,true);
  assert.doesNotMatch(all,/g-score-covered/);
  assert.match(all,/data-score-card="HA"/);
  assert.match(all,/data-score-card="CJ"/);
  assert.equal((all.match(/data-review-hand-seat/g)||[]).length,4);
});

test('auction calls are visible at the bidder seats and prior plays stay read-only', () => {
  const auction = {...step,phase:'bid',event:{type:'pass',seat:2},declarer:null,call:null,bid:{seat:4,points:17,suit:'D'}};
  const html = practiceReviewMarkup(auction,record,false,[null,null,{type:'pass'},null,{type:'bid',suit:'D',points:17}]);
  assert.match(html,/data-seat="2"[^]*?g-seat-detail">패스 · 2장/);
  assert.match(html,/data-seat="4"[^]*?g-seat-detail">♦ 17점 · 2장/);
  assert.doesNotMatch(html,/data-score-seat=|<button|data-play-seat=/);
});
