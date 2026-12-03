import assert from 'node:assert/strict';
import test from 'node:test';
import {practiceReviewMarkup} from '../practice-review-ui.js';

const record = {names:['<주공>', '나', '친구', '다음', '끝']};
const step = {seat:1, dealNo:1, hands:[null,['H2'],null,null,null], counts:[2,1,2,2,2],
  table:[], winner:null, kitty:null, discarded:null, declarer:0, bid:{seat:0,suit:'H',points:17},
  friendKnown:false, friend:null, call:{kind:'card',card:'SA'}};

test('personal practice review only renders projected cards and safely displays player names', () => {
  const html = practiceReviewMarkup({...step,event:{type:'discard',seat:0,contract:step.bid}},record,false);
  assert.equal((html.match(/class="review-card /g)||[]).length,1);
  assert.match(html,/내가 보던 손패/);
  assert.match(html,/&lt;주공&gt;/);
  assert.doesNotMatch(html,/<주공>|바닥패|묻은 패|모두의 손패|<button/);
});

test('review identifies demanded suit, joker calls, trick winner and captured points', () => {
  const table = [{seat:0,card:'C3',jokerCall:true},{seat:1,card:'JK'},{seat:2,card:'C7'},
    {seat:3,card:'CQ'},{seat:4,card:'CA'}];
  const html = practiceReviewMarkup({...step,event:{type:'play',...table[4]},table,winner:4,trickPoints:2},record,false);
  assert.match(html,/조커콜/);
  assert.match(html,/트릭 승자 · 끝 · 2점 획득/);
  assert.match(html,/class="winner"/);
  const called = {seat:0,card:'JK',suit:'S'};
  const led = practiceReviewMarkup({...step,event:{type:'play',...called},table:[called]},record,false);
  assert.match(led,/스페이드 요구/);
});

test('a claim shows only the declared line and does not render it as played tricks', () => {
  const html = practiceReviewMarkup({...step,event:{type:'claim',seat:2,line:[{card:'C3',jokerCall:true},{card:'SA'}]}},record,false);
  assert.match(html,/친구 · 세팅 선언/);
  assert.match(html,/선언자의 남은 카드 순서/);
  assert.match(html,/조커콜/);
  assert.doesNotMatch(html,/review-trick|트릭 승자/);
});
