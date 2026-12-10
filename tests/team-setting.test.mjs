import assert from 'node:assert/strict';
import test from 'node:test';
import {applyAction as tableAction, createGame, resolveSetting} from '../table-deal.js';
import {analyzeSetting, settingPosition} from '../table-claim.js';
import {applyAction, createGame as deal, DECK, legalPlays, mighty, winningPlay} from '../engine.js';
import {rngFor} from '../lab/game.js';
import {withSeenCards} from './setting-history.fixture.mjs';
import {beginGameRecord,recordAcceptedMove} from '../supabase/functions/chip-hand/game-record.js';
import {replayProjection} from '../supabase/functions/replay-vault/projection.js';

function game(hands, more={}) {
  return withSeenCards(Object.assign(createGame(),{phase:'play',declarer:0,turn:0,trickNo:11-hands[0].length,
    bid:{seat:0,suit:'H',points:14},call:{kind:'none'},friend:null,friendKnown:true,
    hands,discarded:[],trick:[],...more}));
}
function fixedLineWorks(g,line) {
  const who=g.turn, origin=g.trickNo;
  const team=s=>s===g.declarer || s===g.friend;
  function check(hands,seat,number,trick) {
    const st={...g,trickNo:number,trick};
    let replies=legalPlays(st,hands[seat]);
    if(seat===who) replies=replies.filter(m=>m.card===line[number-origin].card &&
      (trick.length || (m.suit===line[number-origin].suit && m.jokerCall===line[number-origin].jokerCall)));
    return replies.length>0 && replies.every(m=>{
      const table=[...trick,{seat,...m}], next=hands.map((h,i)=>i===seat?h.filter(c=>c!==m.card):h);
      if (table.length<5) return check(next,(seat+1)%5,number,table);
      const winner=winningPlay(st,table).seat;
      return team(winner)===team(who) && (number===10 || check(next,winner,number+1,[]));
    });
  }
  return check(g.hands,who,origin,[]);
}

test('trump A32 never assumes the outstanding K and Q are split',()=>{
  const split=game([['HA','H3','H2'],['HK','D9','SK'],['HQ','S2','C4'],['D4','CQ','S4'],['C7','DK','CA']]);
  const joined=structuredClone(split);
  [joined.hands[1][1],joined.hands[2][0]]=[joined.hands[2][0],joined.hands[1][1]];
  assert.deepEqual(settingPosition(split),settingPosition(joined));
  assert.deepEqual(analyzeSetting(split),analyzeSetting(joined));
  assert.equal(analyzeSetting(split).success,false);
  const aceFirst=[{card:'HA'},{card:'H3'},{card:'H2'}];
  assert.equal(fixedLineWorks(split,aceFirst),true);
  assert.equal(fixedLineWorks(joined,aceFirst),false);
});

const allies=()=>game([['H2','H3'],['SA','C2'],['CA','DK'],['D2','S8'],['C4','C5']],
  {call:{kind:'card',card:'SA'},friend:1,friendKnown:false});
test('all remaining trump plus Mighty friend wins for every legal partner response and reveal timing',()=>{
  const g=allies(), proof=analyzeSetting(g);
  assert.equal(proof.teamSweep,true);
  const p=settingPosition(g);
  assert.equal(p.friend,null); assert.equal('hands' in p,false);
  assert.deepEqual(p.hand,g.hands[0]);
  for (const friend of [1,2,3,4]) {
    const variant=structuredClone(g);
    [variant.hands[1],variant.hands[friend]]=[variant.hands[friend],variant.hands[1]];
    variant.friend=friend;
    assert.deepEqual(settingPosition(variant),p);
    assert.deepEqual(analyzeSetting(variant),proof);
    assert.ok(fixedLineWorks(variant,proof.line));
  }
  const expectedHands=structuredClone(g.hands);
  const earlier=g.playedTricks.length;
  resolveSetting(g,0,proof);
  assert.equal(g.result.setting.teamSweep,true);
  assert.deepEqual(g.settingHands,expectedHands);
  assert.equal(g.result.points,3);
  assert.ok(g.scores[1]>0);
  assert.equal(g.scores[0]+g.scores[1],3);
  assert.equal(g.playedTricks.length,earlier);
});
test('an unplayed enemy Joker and a continuation requiring the partner to help both prevent an offer',()=>{
  const g=allies(); g.hands[4][1]='JK'; withSeenCards(g);
  assert.equal(analyzeSetting(g).success,false);
  const mixed=allies(); mixed.hands[0][1]='D4'; withSeenCards(mixed);
  assert.equal(analyzeSetting(mixed).success,false);
  for(const line of [[{card:'D4'},{card:'H2'}],[{card:'H2'},{card:'D4'}]]) {
    assert.equal(fixedLineWorks(mixed,line),false);
  }
});
test('a defender does not find out that the unseen trump ace was buried',()=>{
  const g=game([['HK','HQ'],['D9','SK'],['S2','C4'],['D4','CQ'],['C7','DK']],
    {declarer:4,discarded:['HA','C5','D7']});
  const v=settingPosition(g);
  assert.deepEqual(v.discarded,[]);
  const liveAce=structuredClone(g);
  [liveAce.discarded[0],liveAce.hands[4][0]]=[liveAce.hands[4][0],liveAce.discarded[0]];
  assert.deepEqual(settingPosition(liveAce),v);
  assert.deepEqual(analyzeSetting(liveAce),analyzeSetting(g));
  assert.equal(analyzeSetting(g).success,false);
});
test('defensive teammates can sweep when public play rules out the declarer holding Mighty',()=>{
  const g=game([['H2','H3'],['SA','C2'],['CA','DK'],['D2','S8'],['C4','C5']],
    {declarer:4,discarded:['S2','C6','D8']});
  // This previous ordinary off-suit play publicly establishes that the
  // solo declarer can hold neither an ordinary spade nor the spade Mighty.
  const seen=g.playedTricks.flatMap(t=>t.cards).filter(p=>p.card!=='S6'&&p.card!=='D3');
  g.playedTricks=[{cards:[{seat:3,card:'S6'},{seat:4,card:'D3'},...seen.splice(0,3)]}];
  while(seen.length) g.playedTricks.push({cards:seen.splice(0,5)});
  const proof=analyzeSetting(g);
  assert.ok(proof.teamSweep);
  assert.ok(fixedLineWorks(g,proof.line));
  resolveSetting(g,0,proof);
  assert.equal(g.result.points,0);
  assert.equal(g.scores[0]+g.scores[1],3);
});

test('fixed orders survive every legal reply on 150 independently played real endgames',()=>{
  let offered=0, denied=0;
  for (let i=0;i<150;i++) {
    const rng=rngFor(19312+i), suit=['S','H','D','C','N'][i%5];
    const g=deal({firstSeat:i%5,rules:{minBid:14,allowFirstFriend:true,allowFirstJokerCall:!!(i%2),allowLastJoker:!!(i%3)},random:rng});
    const act=action=>applyAction(g,g.turn,action,rng);
    act({type:'bid',suit,points:14});
    while(g.phase==='bid') act({type:'pass'});
    act({type:'discard',cards:g.hands[g.turn].slice(-3)});
    act({type:'friend',...[{kind:'first'},{kind:'none'},{kind:'card',card:mighty(suit)},
      {kind:'card',card:'JK'}][i%4]});
    while(g.trickNo<9) {
      const moves=legalPlays(g,g.hands[g.turn]);act({type:'play',...moves[Math.floor(rng()*moves.length)]});
    }
    const proof=analyzeSetting(g);
    if (proof.success) {
      offered++;assert.ok(fixedLineWorks(g,proof.line),'unsafe offer on seeded deal '+i);
    } else denied++;
  }
  assert.ok(offered>=10 && denied>=10);
});

test('an official team sweep reproduces both team piles and the certified card order in private and public replay',()=>{
  const rng=rngFor(16),g=createGame({random:rng});
  const bots=[false,true,true,true,true], rec=beginGameRecord(g,bots,bots.map(()=>null));
  function act(a,proof) {
    const seat=g.turn, deal=g.dealNo;
    if(proof) resolveSetting(g,seat,proof);else tableAction(g,seat,a,rng);
    recordAcceptedMove({round:g,bots,gameRecord:rec},deal,seat,a.type,bots[seat]?'ai':'human');
  }
  act({type:'bid',suit:'H',points:14});
  while(g.phase==='bid') act({type:'pass'});
  act({type:'prepare',cards:g.hands[0].filter(c=>c[0]!=='H').slice(0,3),friend:{kind:'card',card:'SA'}});
  while(g.trickNo<9) {
    const seat=g.turn, options=legalPlays(g,g.hands[seat]);
    const priority=m=>m.card==='SA'?10:m.card[0]==='H'?(seat===0?2:-2):0;
    options.sort((a,b)=>priority(a)-priority(b));
    act({type:'play',...options[0]});
  }
  assert.deepEqual(g.hands[0],['H6','H2']);assert.equal(g.friendKnown,false);
  const proof=analyzeSetting(g);assert.equal(proof.teamSweep,true);
  assert.ok(fixedLineWorks(g,proof.line));
  act({type:'claim'},proof);
  assert.equal(rec.result.setting.teamSweep,true);
  assert.deepEqual(rec.result.scores,g.scores);
  for(const publicOnly of [true,false]) {
    const out=replayProjection({record:rec,seat:0,finishedAt:'2026-12-10T01:00:00Z'},{publicOnly});
    const result=out.steps.at(-1).result;
    assert.deepEqual(result,g.result);
    assert.deepEqual(out.steps.find(step=>step.event.type==='claim').event.line,proof.line);
    assert.equal(out.steps.filter(step=>step.event.type==='play').length,40);
    if(publicOnly) assert.ok(out.steps.every(step=>step.hands.every(h=>h===null)));
  }
});

test('a real seven-trick history leaves trump K and Q ambiguous, and both deals replay without a claim',()=>{
  const tails=[['HA','H3','H2'],['HK','DK','S4'],['HQ','D3','C6'],['C4','C5','D5'],['C7','C8','S5']];
  const kitty=['JK','SA','C2'], filler=DECK.filter(c=>!tails.flat().includes(c)&&!kitty.includes(c));
  const suit=s=>filler.filter(c=>c[0]===s);
  const chunks=[];
  for(const s of ['S','D']) {const h=suit(s);chunks.push(h.slice(0,5).reverse(),h.slice(5).reverse());}
  const clubs=suit('C'), hearts=suit('H');
  chunks.push(clubs.slice(0,5).reverse(),hearts.slice(0,5).reverse(),[...hearts.slice(5).reverse(),...clubs.slice(5)]);
  let first=null;
  for(const joined of [false,true]) {
    const g=createGame({random:rngFor(147)}), left=tails.map(h=>[...h]);
    if(joined) [left[1][1],left[2][0]]=[left[2][0],left[1][1]];
    g.hands=left.map((h,i)=>[...h,...chunks.map(cards=>cards[i])]);
    g.kitty=[...kitty];
    const bots=[false,true,true,true,true],record=beginGameRecord(g,bots,bots.map(()=>null));
    const act=a=>{
      const seat=g.turn,number=g.dealNo;tableAction(g,seat,a);
      recordAcceptedMove({bots,round:g,gameRecord:record},number,seat,a.type,bots[seat]?'ai':'human');
    };
    act({type:'bid',suit:'H',points:14});while(g.phase==='bid') act({type:'pass'});
    act({type:'prepare',cards:kitty,friend:{kind:'none'}});
    for(const cards of chunks) {assert.equal(g.turn,0);for(const card of cards) act({type:'play',card});}
    assert.equal(g.turn,0);assert.equal(g.trickNo,8);
    const obs=settingPosition(g);
    if(first)assert.deepEqual(obs,first);else first=obs;
    assert.equal(analyzeSetting(g).success,false);
    assert.equal(fixedLineWorks(g,[{card:'HA'},{card:'H3'},{card:'H2'}]),!joined);
    while(!g.result) act({type:'play',...legalPlays(g,g.hands[g.turn])[0]});
    const out=replayProjection({record,seat:0,finishedAt:'2026-12-10T01:00:00Z'},{publicOnly:true});
    assert.equal(out.steps.filter(s=>s.event.type==='play').length,50);
    assert.equal(out.steps.some(s=>s.event.type==='claim'),false);
    assert.deepEqual(out.steps.at(-1).result,g.result);
  }
});

test('a side-suit winner followed by the last trump survives an early Mighty overtake',()=>{
  const g=game([['D5','H4'],['SA','S2'],['S3','S4'],['S5','S6'],['S7','C2']],
    {call:{kind:'card',card:'SA'},friendKnown:false,friend:1,discarded:['D9','C7','H9']});
  const verdict=analyzeSetting(g,{maxWork:64});
  assert.equal(verdict.teamSweep,true);
  assert.deepEqual(verdict.line,[{card:'D5'},{card:'H4'}]);
  assert.ok(fixedLineWorks(g,verdict.line));
  const alternative=structuredClone(g);
  [alternative.discarded[0],alternative.hands[4][1]]=[alternative.hands[4][1],alternative.discarded[0]];
  assert.equal(analyzeSetting(alternative).success,false);
  // An observer at the same seat who did not bury must see the same inputs in both deals.
  for(const v of [g,alternative])Object.assign(v,{declarer:2,friendKnown:true,friend:null,call:{kind:'none'}});
  assert.deepEqual(settingPosition(g),settingPosition(alternative));
  assert.deepEqual(settingPosition(g).discarded,[]);
  assert.deepEqual(analyzeSetting(g),analyzeSetting(alternative));
});
