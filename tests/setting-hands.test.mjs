import test from 'node:test';
import assert from 'node:assert/strict';
import {DECK} from '../engine.js';
import {createGame,applyAction,getSpectatorView,getView,resolveSetting} from '../table-deal.js';
import {analyzeSetting} from '../table-claim.js';
import {validSettingHands,settingHandMarkup} from '../setting-hands.js';
import {appendPersonalReplay} from '../personal-replay.js';

test('ten-card claim exposes exactly the remaining hands to all seats and spectators, only after the claim',()=>{
  const own=['SA','SK','SQ','SJ','S10','S9','S8','S7','S6','S5'], buried=['JK','H10','D2'];
  const rest=DECK.filter(c=>!own.includes(c)&&!buried.includes(c));
  const g=createGame({firstSeat:0,random:()=>0});
  g.hands=[own.slice(),...Array.from({length:4},(_,i)=>rest.slice(i*10,i*10+10))];g.kitty=buried.slice();
  applyAction(g,0,{type:'bid',points:20,suit:'N'});
  applyAction(g,0,{type:'prepare',cards:buried,friend:{kind:'none'}});
  const expected=structuredClone(g.hands);
  const view=()=>[getSpectatorView(g),...Array.from({length:5},(_,i)=>getView(g,i))];
  assert.ok(view().every(v=>!('settingHands' in v)));
  assert.throws(()=>resolveSetting(g,0,{success:false}));
  assert.ok(view().every(v=>!('settingHands' in v)));
  resolveSetting(g,0,analyzeSetting(g));
  for (const v of view()) {
    assert.deepEqual(v.settingHands,expected);assert.equal(v.settingHands.flat().length,50);
    assert.ok(v.settingHands.flat().every(c=>!buried.includes(c)));
  }
  const spectator=getSpectatorView(g);assert.deepEqual(spectator.hand,[]);assert.deepEqual(spectator.discarded,[]);
  spectator.settingHands[0].pop();assert.deepEqual(getView(g,1).settingHands,expected);
  const receipt={handId:'8ae6a414-8012-4ea7-957d-0c6748431853',revision:42,seat:2,names:['a','b','c','d','e'],game:getView(g,2)};
  const local=appendPersonalReplay(null,receipt);
  assert.deepEqual(local.steps.at(-1).settingHands,expected);
  assert.ok(local.steps.slice(0,-1).every(s=>!s.settingHands));
  g.result={...g.result,setting:undefined};
  assert.ok(view().every(v=>!('settingHands' in v)));
});
test('miniature hand faces preserve valid cards and reject incomplete or duplicated reveals',()=>{
  const hands=[['JK','D10'],['C2','S5'],['HA','H8'],['SK','CA'],['HJ','D2']];
  assert.ok(validSettingHands(hands,2)); const html=settingHandMarkup(hands,0,'D');
  assert.ok(html.indexOf('♦10')<html.indexOf('★J'));assert.match(html,/aria-label="조커"/);
  assert.equal(settingHandMarkup([...hands.slice(0,4),hands[0]],1,'H'),'');
  assert.equal(settingHandMarkup(undefined,1,'H'),'');
});
