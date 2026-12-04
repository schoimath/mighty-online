import test from 'node:test';
import assert from 'node:assert/strict';
import {chipManifest} from '../chip-play.js';
import {appendPersonalReplay} from '../personal-replay.js';
import {HostSession} from '../session.js';
import {chipManifestDigest,operateHand,publicHandReceipt} from '../supabase/functions/chip-hand/hand.js';
import {createGame,getSpectatorView} from '../table-deal.js';
import {settlements} from '../table-scoring.js';

const astra='astra_62_v4_1', opus='claude_opus55_v4';
const human='00000000-0000-4000-8000-000000000001';
const guest='00000000-0000-4000-8000-000000000002';
const models=[astra,opus,astra,opus,astra];
const bots=[false,false,true,true,true];
const names=['방장','친구','AI 별','AI 구름','AI 바다'];
const spec={room:'TABLE2',host:human,handId:'00000000-0000-4000-8000-000000000010',
  firstSeat:0,seats:[human,guest,null,null,null],models,names};
const profile=(nickname,model)=>({nickname,model});
const ranked=[null,null,profile('jun_92',astra),profile('콩',opus),null];

test('new official offers sign a server-allocation opt-in. Old offers cannot be silently upgraded',async()=>{
  // Fingerprinted before ranked profiles existed; an outstanding consent
  // from that release must still start exactly the originally approved hand.
  const owner='30150bba-1030-4fb5-b88a-cba95767ff40';
  assert.equal(await chipManifestDigest({host:owner,room:'PUB001',seats:[owner,null,null,null,null],
    names:['tester','two','three','four','five'],models:Array(5).fill('astra_62_v4'),firstSeat:0}),
    'f1e161a20d02e12b3e108ec41443bd753fbd19fda59920d449e92af719bf4633');
  const table=new HostSession('방장',undefined,models);
  const offer=chipManifest(table.plannedTable(),'TABLE2',human,new Map([[null,human]]));
  assert.equal(offer.rankedAI,1);
  const oldDigest=await chipManifestDigest(spec);
  const next={...spec,rankedAI:1};
  assert.notEqual(await chipManifestDigest(next),oldDigest);
  assert.throws(()=>chipManifestDigest({...spec,rankedAI:2}),/참가 방식/);
  assert.equal(await chipManifestDigest({...spec,rankedBots:ranked}),oldDigest);
  for (const [input,active] of [[spec,false],[next,true]]) {
    let saved;
    const db={async start(hand,approved,s) {
      saved=s;
      return {hand,room:approved.room,host:approved.host,seats:approved.seats,state:s,revision:0,
        rankedBots:active?ranked:undefined,seatBalances:[1000,1000,1248,1136,null]};
    }};
    const data=await operateHand({...input,op:'start',rankedBots:[profile('fake',astra)]},human,db);
    assert.equal(saved.rankedAI===1,active);
    assert.equal(saved.rankedBots,undefined);
    assert.deepEqual(saved.names,names);
    assert.equal(data.names[2],active?'AI jun_92':names[2]);
    assert.equal(data.seatBalances[2],active?1248:null);
    assert.equal(appendPersonalReplay(null,data)?.names[2],data.names[2]);
  }
});

test('watch projections disclose only the model, nickname and chips for an original ranked AI seat',()=>{
  const row={host:human,hand:spec.handId,room:'TABLE2',seats:spec.seats,revision:0,settled:false,
    state:{rankedAI:1,round:createGame(),names,models,bots:[true,false,true,true,true],dueAt:0},
    rankedBots:[profile('forged',astra),null,{...ranked[2],privateId:'not-public'},profile('wrong-model',astra),null],
    seatBalances:[123,1000,1248,1136,17]};
  const r=publicHandReceipt(row);
  assert.deepEqual(r.names,['AI 솔','친구','AI jun_92','AI 구름','AI 바다']);
  assert.deepEqual(r.rankedBots,[null,null,ranked[2],null,null]);
  assert.deepEqual(r.seatBalances,[null,1000,1248,null,null]);
  assert.deepEqual(r.publicGame.hand,[]);
  const legacy=publicHandReceipt({...row,state:{...row.state,rankedAI:undefined}});
  assert.equal(legacy.rankedBots,undefined);
  assert.equal(legacy.names[2],'AI 별');
  assert.equal(legacy.seatBalances[2],null);
});

test('room scoreboard identifies named players across seat changes, repeat receipts and host recovery',()=>{
  let table=new HostSession('방장',undefined,models,10,{publicRoom:true});
  table.addGuest('guest','친구');
  const publicGame=getSpectatorView(createGame()), initial={handId:spec.handId,revision:0,publicGame,bots,models,rankedBots:ranked};
  table.startChipHand(initial);
  assert.equal(table.players[2].name,'AI jun_92');
  assert.equal(table.players[2].modelId,astra);
  const who=table.players.map(p=>p.memberId);
  table=HostSession.restore(table.handoffState());
  const result={...publicGame,phase:'result',turn:null,bid:{seat:0,suit:'D',points:16},
    result:{won:true,points:18,target:16,declarer:0,friend:2}};
  const packet={...initial,revision:3,publicGame:result,bots:[false,true,true,true,true]};
  assert.equal(table.syncChipHand(packet),true);
  assert.equal(table.syncChipHand(packet),false);
  const d=settlements(result.result,'D',result.scoringVersion);
  const members=table.hostView().scoreboard.members;
  for(let i=0;i<5;i++) assert.equal(members.find(p=>p.id===who[i]).lastDelta,d[i]);
  assert.equal(members.find(p=>p.id===who[1]).name,'친구');
  assert.equal(members.find(p=>p.id===who[2]).name,'AI jun_92');
  assert.deepEqual(table.hostView().scoreboard.panelMemberIds,who);
  // Same physical seat, different AI next hand. Another seat brings jun_92 back.
  const next={...initial,handId:'00000000-0000-4000-8000-000000000011',bots:[false,true,true,true,true],
    rankedBots:[null,null,profile('mellow',astra),null,profile('jun_92',astra)]};
  table.startChipHand(next);
  assert.equal(table.players[4].memberId,who[2]);
  assert.notEqual(table.players[2].memberId,who[2]);
  assert.equal(table.hostView().scoreboard.members.find(p=>p.id===who[2]).total,d[2]);
  assert.equal(table.hostView().scoreboard.members.find(p=>p.name==='AI mellow').total,0);
});

test('ranked opponents never occupy waiting chairs or count as humans on the public directory',()=>{
  let table=new HostSession('방장',undefined,models,10,{publicRoom:true});
  table.addGuest('guest','친구');
  const humanChairs=['방장','친구',null,null,null];
  const checkDirectory=()=>{const s=table.publicSummary();assert.equal(s.humanCount,2);assert.deepEqual(s.seats,humanChairs);};
  const checkWaiting=()=>{for(const v of [table.hostView(),table.viewFor('guest')]) {
    assert.equal(v.game,null);assert.deepEqual(v.players.map(p=>p?.name??null),humanChairs);
  }};
  checkDirectory(); checkWaiting();
  const publicGame=getSpectatorView(createGame()), initial={handId:spec.handId,revision:0,publicGame,bots,models,rankedBots:ranked};
  table.startChipHand(initial);
  assert.equal(table.hostView().players[2].name,'AI jun_92'); checkDirectory();
  table=HostSession.restore(table.handoffState()); checkDirectory();
  table.syncChipHand({...initial,revision:7,publicGame:{...publicGame,phase:'result',turn:null,bid:{seat:0,suit:'C',points:15},
    result:{won:true,points:17,target:15,declarer:0,friend:1}}});
  checkDirectory();table.returnToRoom();checkDirectory();checkWaiting();
  table=HostSession.restore(table.handoffState());checkDirectory();checkWaiting();
});
