import assert from 'node:assert/strict';
import test from 'node:test';
import agents, {factories} from '../agent-kit/registry.js';
import {isModelId, isSelectableModel, modelsForChoice} from '../lab/table-agents.js';
import {HostSession} from '../session.js';
import {roomModelOption,modelSummary} from '../model-picker.js';
import {chipManifest} from '../chip-play.js';
import {createGame, getSpectatorView} from '../table-deal.js';
import {chipManifestDigest} from '../supabase/functions/chip-hand/hand.js';
import {advanceDeals,beginOffer} from '../supabase/functions/public-lobby/deals.js';
import {createLiveEnv} from '../lab/live-game.js';
import {runAgent} from '../agent-kit/protocol.js';

const old = 'astra_62_v4_4', updated = 'astra_62_v4_4_1', opus = 'opus_v4_3';
const previous = [old, opus, opus, old, opus], next = [updated, opus, opus, updated, opus];

test('both Astra engines retain their own factory while only the patch is offered for new hands', () => {
  const legacy = agents.find(a => a.id === old), current = agents.find(a => a.id === updated);
  const original = agents.find(a => a.id === 'astra_62_v4');
  assert.equal(original?.label, '아스트라 6.2 v4');
  assert.equal(legacy?.label, '아스트라 6.2 v4.4');
  assert.equal(current?.label, '아스트라 6.2 v4.4.1');
  assert.deepEqual(modelsForChoice(original.id), Array(5).fill(updated));
  assert.equal(isSelectableModel(original.id), false);
  for (const model of [legacy, current]) {
    assert.equal(factories.get(model)?.observationOnly, true);
    assert.equal(isModelId(model.id), true);
  }
  assert.notEqual(factories.get(legacy), factories.get(current));
  assert.equal(isSelectableModel(old), false);
  assert.equal(isSelectableModel(updated), true);
  assert.deepEqual(modelsForChoice(old), Array(5).fill(updated));
});

test('a pinned v4.3 and both v4.4 patches take distinct legal plays from a synthetic second-trick position', () => {
  // Public simulator seed 325701377. Only the declarer's seat observation.
  const rules={minBid:14,allowFirstFriend:true,allowFirstJokerCall:false,allowLastJoker:false,scoringVersion:'contract-reward-13-v3'};
  const hand=['SA','S8','H6','C9','C7','C6','C5','C4','JK'];
  const view={seat:4,hand,knownKitty:['S8','H6','C6'],discarded:['HJ','H5','H3'],
    bidHistory:[{seat:2,pass:true},{seat:3,pass:true},{seat:4,suit:'C',points:14},{seat:0,pass:true},
      {seat:1,suit:'D',points:15},{seat:4,suit:'N',points:15},{seat:1,suit:'D',points:16},
      {seat:4,suit:'N',points:16},{seat:1,pass:true}],
    contract:{seat:4,suit:'C',points:18},call:{kind:'card',card:'CA'},friendReveal:null,
    playedTricks:[{winner:4,cards:['SK','S3','S6','S4','S7'].map((card,i)=>({seat:(i+4)%5,card}))}],trick:[],
    choices:{plays:[...hand.slice(0,-1).map(card=>({card})),...['S','H','D','C'].map(suit=>({card:'JK',suit}))]}};
  for(const [id,expected] of [['astra_62_v4_3',{card:'JK',suit:'S'}],[old,{card:'C4'}],[updated,{card:'C4'}]]){
    assert.deepEqual(agents.find(a=>a.id===id).pickCardToPlay(rules,structuredClone(view)),expected);
  }
});

test('v4.4.1 promotes an ordinary non-declarer lead while v4.4 keeps its original card', () => {
  const env=createLiveEnv({seed:40491211,firstSeat:0});
  const legacy=agents.find(a=>a.id===old), patch=agents.find(a=>a.id===updated);
  while(!env.done){
    const v=env.observe(env.turn),seed=8001+v.seat,action=runAgent(legacy,v,seed);
    if(v.phase==='play' && v.trickNo===5 && !v.trick.length){
      assert.notEqual(v.seat,v.declarer);
      assert.equal(action.card,'SJ');
      assert.equal(runAgent(patch,v,seed).card,'SQ');
      return;
    }
    env.step(action);
  }
  assert.fail('public fixture did not reach the sampled lead');
});

test('upgrading a saved random lineup preserves each Opus seat and leaves manual v3 choices alone', () => {
  const room = HostSession.restore(new HostSession('host', undefined, previous).handoffState());
  assert.equal(room.modelChoice, 'random');
  assert.equal(room.prepareSelectableModels(), true);
  assert.deepEqual(room.plannedTable().models, next);
  const revision = room.revision;
  assert.equal(room.prepareSelectableModels(), false);
  assert.equal(room.revision, revision);
  for (const id of ['astra_62_v3','claude_opus55_v3']) {
    const stable = new HostSession('host', undefined, Array(5).fill(id));
    assert.equal(stable.prepareSelectableModels(), false);
    assert.deepEqual(stable.plannedTable().models, Array(5).fill(id));
  }
});

test('a pre-series offer and its restored live hand retain v4.4 until the next fresh offer', async () => {
  const room = new HostSession('host', undefined, previous);
  const owner = crypto.randomUUID(), accounts = new Map([[null,owner]]);
  const spec = chipManifest(room.plannedTable(), 'PUB001', owner, accounts);
  const committed = await chipManifestDigest(spec);
  const state = {roomCode:'PUB001',host:'host',members:{host:{accountId:owner}},offer:{spec,status:'starting',manifest:committed}};
  beginOffer(state, room, 10);
  assert.deepEqual(state.offer.spec.models, previous);
  assert.deepEqual(room.botModels, previous);
  assert.equal(await chipManifestDigest(state.offer.spec), committed);

  const publicGame = getSpectatorView(createGame({rules:spec.rules,firstSeat:spec.firstSeat}));
  const packet = {handId:spec.handId,revision:0,publicGame,bots:spec.seats.map(id => id === null)};
  room.startChipHand(packet);
  const restored = HostSession.restore(room.handoffState());
  assert.equal(restored.prepareSelectableModels(), false);
  assert.deepEqual(restored.botModels, previous);
  restored.syncChipHand({...packet,revision:1,publicGame:{...publicGame,phase:'result',turn:null,
    bid:{seat:0,points:15,suit:'H'},declarer:0,friend:null,friendKnown:true,
    result:{won:true,points:15,target:15,declarer:0,friend:null}}});
  state.offer = null;
  beginOffer(state, restored, 20);
  assert.deepEqual(state.offer.spec.models, next);
  assert.notEqual(state.offer.spec.handId, spec.handId);
  assert.deepEqual(spec.models, previous);
  assert.equal(await chipManifestDigest(spec), committed);
});

for (const [old,updated,oldLabel,nextLabel] of [
  ['astra_62_v4_1','astra_62_v4_4_1','아스트라 6.2 v4.1','아스트라 6.2 v4.4.1'],
  ['astra_62_v4_3','astra_62_v4_4_1','아스트라 6.2 v4.3','아스트라 6.2 v4.4.1'],
  ['astra_62_v4_4','astra_62_v4_4_1','아스트라 6.2 v4.4','아스트라 6.2 v4.4.1'],
  ['claude_opus55_v4','opus_v4_3','Opus 5.5 v4','Opus-v4.3'],
  ['opus_v4_1','opus_v4_3','Opus 5.5 v4.1','Opus-v4.3']
]) for (const publicRoom of [true,false]) test((publicRoom?'public':'private') +
  ' ranked series pins '+old+' across ten hands and upgrades only at the next series', () => {
  const same = Array(5).fill(old), names = ['jun_92','mori','mellow','JH'];
  let room = new HostSession('host',undefined,same,10,{publicRoom,modelChoice:old});
  for (let n=1;n<=10;n++) {
    const plan=room.plannedTable(), game=getSpectatorView(createGame());
    assert.equal(plan.series.roundNumber,n);
    assert.deepEqual(plan.models,same);
    const reply = {handId:crypto.randomUUID(),seriesRoster:1,series:plan.series,models:same,
      bots:[false,true,true,true,true],revision:0,publicGame:game,
      rankedBots:[null,...names.map(nickname=>({nickname,model:old}))]};
    room.startChipHand(reply);
    room=HostSession.restore(room.handoffState());
    assert.equal(room.prepareSelectableModels(),false);
    assert.deepEqual(room.players.slice(1).map(p=>[p.name,p.modelId]),names.map(n=>['AI '+n,old]));
    const snapshot=room.hostView();
    assert.ok(roomModelOption(snapshot,true).includes(oldLabel+'<'));
    assert.ok(!modelSummary(snapshot).includes(nextLabel));
    room.syncChipHand({...reply,revision:1,publicGame:{...game,phase:'result',turn:null,
      bid:{seat:0,points:15,suit:'H'},declarer:0,friend:null,friendKnown:true,
      result:{won:true,points:15,target:15,declarer:0,friend:null}}});
    room.returnToRoom();
    room=HostSession.restore(room.handoffState());
    if(n<10) {
      assert.equal(room.prepareSelectableModels(),false);
      assert.ok(modelSummary(room.hostView()).includes(oldLabel+'<'));
    }
  }
  assert.equal(room.plannedTable().series.roundNumber,1);
  assert.deepEqual(room.plannedTable().models,Array(5).fill(updated));
  assert.equal(room.modelChoice,updated);
});

test('a rejected pre-release first-hand offer clears without altering the signed manifest',async()=>{
  const room=new HostSession('host',undefined,previous,10);
  const owner=crypto.randomUUID(),accounts=new Map([[null,owner]]);
  const spec=chipManifest(room.plannedTable(),'PUB001',owner,accounts);
  const digest=await chipManifestDigest(spec);
  const state={roomCode:'PUB001',host:'host',members:{host:{accountId:owner}},
    offer:{status:'starting',spec,manifest:digest}};
  const message='아스트라가 v4.4.1로 업데이트되었습니다. 새 경기는 새로고침 후 다시 시작해 주세요.';
  await advanceDeals(state,room,{start(){throw Object.assign(new Error(message),{status:409});}},10);
  assert.equal(state.offer,null);
  assert.equal(state.dealNotice,message);
  assert.equal(room.chipHandId,null);
  assert.equal(await chipManifestDigest(spec),digest);
  beginOffer(state,room,20);
  assert.deepEqual(state.offer.spec.models,next);
  assert.notEqual(spec.handId,state.offer.spec.handId);
  assert.notEqual(await chipManifestDigest(state.offer.spec),digest);
});
