import test from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_TABLE_SCORING_VERSION, settlementDetails, settlements} from '../table-scoring.js';
import {handOutcome, scoreTable} from '../score-ui.js';
import {applyAction, createGame, getView, getSpectatorView, getTableBotObservation, misdealPoints, resolveSetting} from '../table-deal.js';
import {legalPlays} from '../engine.js';
import {strategyRequest, playRequest} from '../agent-kit/protocol.js';
import {rngFor} from '../lab/game.js';

const round = (points, target = 15, friend = 1) => ({points, target, won:points >= target, declarer:0, friend});

// Reorder the three actual packets to exercise a rare legal declaration;
// keep the complete physical deck, using a seeded shuffle for each new deal.
function makeEligible(g) {
  const hand=g.hands[g.turn], other=[...g.hands.filter(h=>h!==hand),g.kitty];
  for(let i=0; i<hand.length && misdealPoints(hand)>0; i++) {
    if(misdealPoints([hand[i]])<=0)continue;
    const pile=other.find(h=>h.some(c=>misdealPoints([c])===0));
    const j=pile.findIndex(c=>misdealPoints([c])===0);
    [hand[i],pile[j]]=[pile[j],hand[i]];
  }
  assert.ok(misdealPoints(hand)<=0);
}
test('only accepted declarations double; all-pass carries the stake and a new hand resets it',()=>{
  for(const enabled of [true,false,'legacy']) {
    const rand=rngFor(222), g=createGame({random:rand,rules:{doubleMisdeal:enabled!==false}});
    if(enabled==='legacy')delete g.rules.doubleMisdeal;
    const action=a=>applyAction(g,g.turn,a,rand);
    for(let i=0; i<3; i++){
      makeEligible(g);
      assert.throws(()=>action({type:'misdeal',dealNo:g.dealNo+1}));
      assert.equal(g.misdealCount,i);
      action({type:'misdeal',dealNo:g.dealNo});
      for(let j=0;j<5;j++)action({type:'pass'});
      assert.equal(g.misdealCount,i+1); assert.equal(g.dealNo,1+2*(i+1));
      assert.equal(getSpectatorView(g).rules.doubleMisdeal,enabled===true);
    }
    const s=strategyRequest(getTableBotObservation(g,g.turn));
    assert.equal(s.observations.misdealCount,3); assert.equal(s.R.doubleMisdeal,enabled===true);
    action({type:'bid',points:20,suit:'N'});
    action({type:'prepare',cards:g.hands[g.turn].slice(0,3),friend:{kind:'none'}});
    assert.equal(playRequest(getTableBotObservation(g,g.turn)).observations.misdealCount,3);
    while(g.phase==='play')action({type:'play',...legalPlays(g,g.hands[g.turn])[0]});
    const exponent=enabled===true?3:0;
    assert.equal(g.result.misdealDoubles??0,exponent);
    assert.equal(getView(g,g.declarer).result.misdealDoubles??0,exponent);
    assert.deepEqual(settlements(g.result,'N'),settlements({...g.result,misdealDoubles:0},'N').map(n=>n*2**exponent));
    assert.equal(createGame({random:rand}).misdealCount,0);
  }
});
test('setting settles the same repeated misdeals and high representable stakes are exact',()=>{
  const g=createGame({random:rngFor(13)});
  Object.assign(g,{phase:'play',trickNo:9,turn:0,declarer:0,bid:{seat:0,suit:'N',points:16},
    call:{kind:'none'},friendKnown:true,misdealCount:5,hands:[['SA','HA'],['S2','H2'],['S3','H3'],['S4','H4'],['S5','H5']]});
  resolveSetting(g,0,{success:true,line:[{card:'SA'},{card:'HA'}]});
  assert.equal(g.result.misdealDoubles,5);
  const base=round(20,16,null);
  assert.equal(settlements({...base,misdealDoubles:25},'N')[0],160*2**25);
  assert.throws(()=>settlements({...base,misdealDoubles:60},'N'),/정산/);
  assert.throws(()=>settlements({...base,misdealDoubles:-1},'N'),/딜미스/);
});

test('each seat sees its own victory or defeat even when everyone settles zero points', () => {
  for (const [seat,role] of [[0,'주공'],[1,'프렌드'],[4,'야당']]) {
    for (const result of [round(13,13),round(14,15),round(17,15)]) {
      const won = (seat === result.declarer || seat === result.friend) === result.won;
      assert.deepEqual(handOutcome(result, seat, 'H', null),{title:won ? '승리' : '패배',role,won});
    }
  }
  assert.equal(handOutcome(round(12,14,null),1,'H',null).title,'승리 (노프)');
  assert.deepEqual(handOutcome(round(12,14,1),-1,'H',null),{title:'야당 승리',role:null,won:null});
  assert.deepEqual(handOutcome(round(15,14,null),-1,'H',null),{title:'여당 승리 (노프)',role:null,won:null});
  assert.equal(handOutcome(round(20,15,null),0,'N','run').title,'승리 (노기 · 노프 · 런)');
  assert.equal(handOutcome(round(10,15,null),0,'N','backrun').title,'패배 (노기 · 노프 · 빽런)');
  assert.equal(handOutcome(round(20),3,'H','run').title,'패배 (런)');
  assert.equal(handOutcome(round(15),0,'N',null).title,'승리 (노기)');
});

test('the result scoreboard marks the original player when an AI has taken the same seat', () => {
  const board = {rounds:2,panelMemberIds:['original'],members:[
    {id:'replacement',name:'교체 AI',seat:0,total:0,lastDelta:null},
    {id:'original',name:'원래 참가자',seat:null,total:8,lastDelta:8}
  ]};
  const table=scoreTable(board,0);
  assert.match(table, /원래 참가자 <small>나<\/small>/);
  assert.doesNotMatch(table, /교체 AI <small>나<\/small>/);
  assert.doesNotMatch(scoreTable(board,-1), /standing-mine/);
});

test('a made contract earns a bid bonus and overtricks, a missed contract loses its shortfall', () => {
  assert.deepEqual(settlements(round(17), 'H'), [12, 6, -6, -6, -6]);
  assert.deepEqual(settlements(round(14), 'H'), [-2, -1, 1, 1, 1]);
  assert.deepEqual(settlements(round(11), 'H'), [-8, -4, 4, 4, 4]);
  assert.deepEqual(settlements(round(10), 'H'), [-20, -10, 10, 10, 10]);
  assert.equal(settlementDetails(round(17, 16), 'H').base, 7);
  assert.equal(settlementDetails(round(15, 15), 'H').base, 4);
  assert.deepEqual(settlements(round(13, 13), 'H'), [0, 0, 0, 0, 0]);
});

test('a solo declarer settles with four opponents at the ordinary rate on wins and losses', () => {
  assert.deepEqual(settlements(round(15,15,null), 'H'), [16, -4, -4, -4, -4]);
  assert.deepEqual(settlements(round(14,15,null), 'H'), [-4, 1, 1, 1, 1]);
  const solo = round(20,15,null);
  assert.deepEqual(settlementDetails(solo,'N'), {base:9, bonuses:['런','노기루다'], multiplier:4, misdealDoubles:0, misdealMultiplier:1, unit:36});
  assert.deepEqual(settlements(solo,'N',LEGACY_TABLE_SCORING_VERSION), [288, -72, -72, -72, -72]);
  assert.deepEqual(settlementDetails(solo,'N',LEGACY_TABLE_SCORING_VERSION).bonuses, ['런','노기루다','노프렌드']);
});

test('run or backrun and no trump each double the stake exactly once', () => {
  assert.deepEqual(settlements(round(20), 'H'), [36, 18, -18, -18, -18]);
  assert.deepEqual(settlements(round(20, 15, null), 'N'), [144, -36, -36, -36, -36]);
  assert.deepEqual(settlements(round(10, 15, null), 'N'), [-80, 20, 20, 20, 20]);
  for (let target = 13; target <= 20; target++) for (let points = 0; points <= 20; points++) {
    for (const friend of [1, null]) for (const suit of ['H','N']) {
      assert.equal(settlements(round(points,target,friend),suit).reduce((a,b) => a+b, 0), 0);
    }
  }
});
