import test from 'node:test';
import assert from 'node:assert/strict';
import {createReplayVault} from '../replay-vault-client.js';
import {practiceReviewMarkup} from '../practice-review-ui.js';
import {hallBaseChipLabel,hallWinners, publicPlayerLabel, scoreLabel, vaultDetails} from '../replay-vault-ui.js';
const own='00000000-0000-4000-8000-000000000001', hand='00000000-0000-4000-8000-000000000002';
const ok=data=>({ok:true,status:200,json:async()=>data});
const client=()=>({url:'https://example.invalid',publishableKey:'public',state:{user:{id:own}},accessToken:async()=>'test'});

test('the public hall requests one global list and never shows an eleventh entry from a cached service',async()=>{
  const rows=Array.from({length:15},(_,i)=>({entryId:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),
    winners:['같은 선수','AI 달'],score:200-i}));
  const v=createReplayVault(client(),{fetcher:async(_url,options)=>{
    assert.equal(options.headers.Authorization,undefined);
    assert.deepEqual(JSON.parse(options.body),{op:'hall'});
    return ok({rows,more:true});
  }});
  assert.deepEqual((await v.hall()).rows,rows.slice(0,10));
});

test('bookmark only sends a hand ID; public replay fetch never obtains user credentials',async()=>{
  const a=client(), sent=[];
  const fetcher=async(url,options)=>{
    assert.equal(url,'https://example.invalid/functions/v1/replay-vault');sent.push(options);
    return ok(sent.length===1?{ok:true}:{record:{kind:'official-public',format:1,status:'complete',steps:[{event:{type:'result'}}]}});
  };
  const v=createReplayVault(a,{fetcher});
  await v.bookmark(own,hand,{hands:[['SA']]});
  assert.deepEqual(JSON.parse(sent[0].body),{op:'save',handId:hand});
  assert.equal(sent[0].headers.Authorization,'Bearer test');
  a.accessToken=()=>assert.fail('must not request credentials for public data');
  await v.publicReplay(hand);
  assert.equal(sent[1].headers.Authorization,undefined);
  assert.deepEqual(JSON.parse(sent[1].body),{op:'public-replay',entryId:hand});
});
test('weekly best uses a separate public request for guests',async()=>{
  const guest=client();guest.state.user=null;guest.accessToken=()=>assert.fail('public listing requested a token');
  const v=createReplayVault(guest,{fetcher:async(_url,opt)=>{
    assert.deepEqual(JSON.parse(opt.body),{op:'hall-weekly'});assert.equal(opt.headers.Authorization,undefined);
    return ok({rows:[{score:'144',settledScore:'1'}]});
  }});
  assert.deepEqual((await v.hall('weekly')).rows,[{score:'144',settledScore:'1'}]);
});
test('a private replay cannot be opened in a public dialog; an unrelated hand is refused in private',async()=>{
  const a=client(),v=createReplayVault(a,{fetcher:async()=>ok({record:{kind:'official-personal',format:1,
    handId:own,status:'complete',steps:[{event:{type:'result'}}]}})});
  await assert.rejects(v.publicReplay(hand),/열 수 없어요/);
  await assert.rejects(v.replay(own,hand),/열 수 없어요/);
});
test('account changes during token retrieval or response discard the previous account operation',async()=>{
  const a=client();let requests=0;
  const v=createReplayVault(a,{fetcher:async()=>{requests++;a.state.user=null;return ok({bookmarks:[],top:[]});}});
  a.accessToken=async()=>{a.state.user=null;return 'token';};
  await assert.rejects(v.bookmark(own,hand),/계정이 변경/);assert.equal(requests,0);
  a.state.user={id:own};a.accessToken=async()=>'token';
  await assert.rejects(v.mine(own),/계정이 변경/);assert.equal(requests,1);
});
test('unavailable and full archive errors do not imply the existence of a private game',async()=>{
  const v=createReplayVault(client(),{fetcher:async()=>({ok:false,status:404,json:async()=>({error:'private metadata'})})});
  await assert.rejects(v.replay(own,hand),/기록을 찾을 수 없어요/);
  const full=createReplayVault(client(),{fetcher:async()=>({ok:false,status:409,json:async()=>({code:'bookmark_limit'})})});
  await assert.rejects(full.bookmark(own,hand),/가득/);
});
test('public viewer omits private hand, buried cards, and the personal seat badge',()=>{
  const r={kind:'official-public',names:['플레이어 1','AI 솔','AI 별','AI 진','AI 달']};
  const step={seat:0,event:{type:'discard'},phase:'friend',declarer:0,friendKnown:false,
    bid:{points:16,suit:'N',seat:0},turn:0,table:[],counts:[10,10,10,10,10],
    hands:Array(5).fill(['HQ']),discarded:['HQ'],kitty:['HQ'],captured:Array(5).fill([])};
  const html=practiceReviewMarkup(step,r,true);
  assert.doesNotMatch(html,/내 손패|다른 자리의 손패|묻은 패|바닥패|<small>나<\/small>|data-review-hand-seat/);
  assert.match(html,/플레이어 1/);assert.match(html,/AI 솔/);
});
test('ranking details support exact chip strings and use the recorded winner nickname',()=>{
  assert.equal(scoreLabel('9007199254740994'),'+9,007,199,254,740,994점');
  assert.equal(scoreLabel(-40),'-40점');
  assert.equal(publicPlayerLabel('밤고양이'),'밤고양이');
  assert.equal(publicPlayerLabel(null),'플레이어');
  assert.equal(publicPlayerLabel('플레이어 5'),'플레이어 5');
  assert.deepEqual(vaultDetails({suit:'N',target:16,role:'declarer',noFriend:true,run:true,points:20,humanCount:1}),['주공','NT 16 공약','노프','런','여당 20점','사람 1 · AI 4']);
});
test('public rankings display only the declared winning team and leave individual role details on personal rows',()=>{
  const game={role:'defender',suit:'S',target:18,nickname:'이전 개인 기록자',names:['패배한 사람','AI 패배'],
    winners:['가나다','AI min.j','겨울','가나다'],winnerIsAi:[false,true,false,false]};
  assert.deepEqual(hallWinners(game).map(w=>w.name),['가나다','AI min.j','겨울','가나다']);
  assert.deepEqual(hallWinners({...game,winners:undefined}),[]);
  assert.deepEqual(vaultDetails(game,{personal:false}),['♠ 18 공약']);
  assert.deepEqual(vaultDetails(game),['야당','♠ 18 공약']);
});
test('highlight every eligible tied scorer without attributing their score to AI or an unknown seat',()=>{
  const row={winners:['달','달','AI 달','별'],winnerIsAi:[false,false,true,false],winnerIsTopScorer:[true,true,false,false]};
  assert.deepEqual(hallWinners(row).map(w=>w.isTop),[true,true,false,false]);
  assert.deepEqual(hallWinners({...row,winnerIsTopScorer:[false,false,true,true]}).map(w=>w.isTop),[false,false,false,true]);
  for(const flags of [undefined,[],[true],[1,'true',null,0]])
    assert.equal(hallWinners({...row,winnerIsTopScorer:flags}).some(w=>w.isTop),false);
  assert.equal(hallWinners({...row,winnerIsAi:undefined}).some(w=>w.isTop),false);
});
test('AI winner styling follows the recorded seat identity even when names look alike',()=>{
  const winners=['AI 솔','AI 솔','별'];
  assert.deepEqual(hallWinners({winners,winnerIsAi:[false,true,true]}).map(w=>w.isAi),[false,true,true]);
  for(const flags of [undefined,[],[true],[1,'true',null]]) {
    assert.deepEqual(hallWinners({winners,winnerIsAi:flags}).map(w=>w.isAi),[false,false,false]);
  }
});
test('spectators see the human winners only on the final scene; defenders who lose stay anonymous',()=>{
  const r={kind:'official-public',names:['플레이어 1','플레이어 2','플레이어 3','AI 달','AI 솔'],
    winnerNames:['작은별','이긴친구','누락돼야함',null,null]};
  const final={seat:0,event:{type:'result'},phase:'result',declarer:0,friendKnown:true,friend:1,
    bid:{points:16,suit:'H',seat:0},turn:null,table:[],counts:[0,0,0,0,0],hands:[null,null,null,null,null],
    result:{declarer:0,friend:1,won:true,points:16,target:16},captured:[null,null,[],[],[]]};
  const before={...final,phase:'bid',event:{type:'bid',seat:0,suit:'H',points:16},result:null,friendKnown:false,friend:null};
  assert.doesNotMatch(practiceReviewMarkup(before,r,false),/작은별|이긴친구|누락돼야함/);
  const html=practiceReviewMarkup(final,r,false);
  assert.match(html,/작은별/);assert.match(html,/이긴친구/);assert.match(html,/플레이어 3/);assert.match(html,/AI 달/);
  assert.doesNotMatch(html,/누락돼야함|내 손패/);
});

test('the result scene uses the real personal settlement and never puts it on a public replay',()=>{
  const r={kind:'official-personal',names:['부엉이','들','별','달','솔'],settledScore:'320'};
  const step={seat:0,event:{type:'result'},phase:'result',declarer:0,friendKnown:true,friend:null,
    bid:{points:16,suit:'N',seat:0},turn:null,table:[],counts:[0,0,0,0,0],hands:[[],null,null,null,null],
    result:{declarer:0,friend:null,won:true,points:20,target:16},captured:[null,[],[],[],[]]};
  assert.match(practiceReviewMarkup(step,r,false),/승리 <b>\+320점/);
  assert.match(practiceReviewMarkup(step,{...r,personalScore:'144',settledScore:'1'},false),/승리 <b>\+144점/);
  assert.doesNotMatch(practiceReviewMarkup(step,{...r,kind:'official-public'},false),/내 정산|\+320점/);
  assert.doesNotMatch(practiceReviewMarkup(step,{...r,settledScore:undefined},false),/내 정산/);
  assert.match(practiceReviewMarkup(step,{...r,settledScore:undefined,scoringVersion:'contract-reward-13-v3'},false),/승리 <b>\+160점/);
});

test('hall reference chips remove only recorded misdeal doubles, never divide the transferred chips',()=>{
  for(const [score,misdealDoubles,settledScore,label] of [
    ['128',2,'1','+32칩'],['128',0,'1','+128칩'],
    ['9007199254740996',2,'1','+2,251,799,813,685,249칩'],
    ['126',2,'1',''],['128',undefined,'1',''],['128',-1,'1','']
  ])assert.equal(hallBaseChipLabel({score,misdealDoubles,settledScore}),label);
});

test('public hall details keep the chip amount next to the government points as a single label',()=>{
  const row={points:20,run:true,humanCount:2,score:'352',misdealDoubles:2};
  assert.deepEqual(vaultDetails(row,{personal:false}),['런','여당 20점 · +88칩','사람 2 · AI 3']);
  assert.deepEqual(vaultDetails(row),['런','여당 20점','사람 2 · AI 3']);
  assert.equal(vaultDetails({...row,misdealDoubles:undefined},{personal:false})[1],'여당 20점');
});
