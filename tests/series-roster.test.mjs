import test from 'node:test';
import assert from 'node:assert/strict';
import {HostSession} from '../session.js';
import {createGame,getSpectatorView} from '../table-deal.js';
import {chipManifest} from '../chip-play.js';
import {roomModelOption} from '../model-picker.js';
import {chipManifestDigest,operateHand} from '../supabase/functions/chip-hand/hand.js';

const astra='astra_62_v4_3', opus='claude_opus55_v4';
const host='00000000-0000-4000-8000-000000000001';
const models=Array(5).fill(astra);
function receipt(table,profiles) {
  const plan=table.plannedTable();
  return {handId:crypto.randomUUID(),seriesRoster:1,series:plan.series,revision:0,
    publicGame:getSpectatorView(createGame()),models:plan.models,
    bots:plan.seats.map(p=>Boolean(p.bot)),
    rankedBots:plan.seats.map((p,i)=>p.bot&&profiles[i]?{nickname:profiles[i],model:plan.models[i]}:null)};
}
function settle(table,opened) {
  const done={...opened,revision:1,publicGame:{...opened.publicGame,phase:'result',turn:null,
    bid:{seat:0,suit:'D',points:15},declarer:0,friend:3,friendKnown:true,
    result:{won:true,points:17,target:15,declarer:0,friend:3}}};
  table.syncChipHand(done);
  assert.equal(table.syncChipHand(done),false);
}

test('the new series convention is signed, never added to a pre-upgrade offer',async()=>{
  const table=new HostSession('host',undefined,models,10), accounts=new Map([[null,host]]);
  const offer=chipManifest(table.plannedTable(),'PUB001',host,accounts);
  assert.equal(offer.seriesRoster,1);
  const previous={...offer,models:Array(5).fill('astra_62_v4_1'),rules:{...offer.rules},names:['host','b','c','d','e']};delete previous.seriesRoster;
  delete previous.rules.doubleMisdeal;
  assert.equal(await chipManifestDigest(previous),'dc538eb519b580cb5ff9a684e432ebaa996834bf8628b976a1f2524c5899a715');
  assert.notEqual(await chipManifestDigest({...previous,seriesRoster:1}),await chipManifestDigest(previous));
  for(const invalid of [{rankedAI:undefined},{seriesRoster:0},{series:undefined}])
    assert.throws(()=>chipManifestDigest({...offer,...invalid}),/경기/);
  for(const input of [offer,previous]){
    const r=await operateHand({...input,op:'start'},host,{async start(hand,spec,state){
      assert.equal(state.seriesRoster,input.seriesRoster);
      return {hand,room:spec.room,host:spec.host,seats:spec.seats,state,revision:0};
    }});
    assert.equal(r.seriesRoster,input.seriesRoster);
  }
});

for(const limit of [10,20,null])test('preserve the lineup across a '+(limit??'unlimited')+'-hand series and handoffs',t=>{
  let frac=0; t.mock.method(Math,'random',()=>frac);
  let table=new HostSession('host',undefined,undefined,limit,{publicRoom:true,modelChoice:'random'});
  table.addGuest('guest','guest');
  const same=table.botModels.slice(),profiles=[null,null,'jun_92','mellow','JH'];
  assert.deepEqual(same,Array(5).fill(astra)); frac=.99;
  const n=limit??23;
  for(let i=1;i<=n;i++) {
    const start=receipt(table,profiles);
    assert.deepEqual(start.series,{roundLimit:limit,roundNumber:i});
    assert.deepEqual(start.models,same);
    table.startChipHand(start);
    for(const [seat,name] of profiles.entries()) if(name&&start.bots[seat])
      assert.equal(table.players[seat].name,'AI '+name);
    if(i===1) {
      table.addGuest('watcher','replacement','reserve');
      assert.equal(table.viewFor('watcher').reservation.seat,null);
      assert.equal(table.players[2].name,'AI jun_92');
    } else if(i===2) {
      assert.equal(table.players[2].name,'replacement');
      assert.equal(table.players[3].name,'AI mellow');
      assert.equal(table.players[4].name,'AI JH');
      table=HostSession.takeOver(table.handoffState(),'guest');
      // On this public table the former host's seat is available for a bot.
      profiles[0]='mori';
    }
    settle(table,start);
    if (i === 1) assert.equal(table.viewFor('watcher').reservation.seat,2);
    table.returnToRoom();
    table=HostSession.restore(table.handoffState());
    if(limit===null||i<limit) {
      assert.equal(table.hostView().modelsLocked,true);
      assert.equal(table.prepareSelectableModels(),false);
      assert.deepEqual(table.botModels,same);
      assert.throws(()=>table.setModelChoice(opus),/새 경기/);
      assert.doesNotMatch(roomModelOption(table.hostView(),true),/<select/);
    }
    assert.ok(table.hostView().players.every(p=>p===null||!p.bot));
  }
  if(limit!==null) {
    assert.equal(table.hostView().modelsLocked,false);
    assert.deepEqual(table.plannedTable().series,{roundNumber:1,roundLimit:limit});
    assert.deepEqual(table.botModels,Array(5).fill(opus));
    assert.match(roomModelOption(table.hostView(),true),/<select/);
    table.setModelChoice(astra);
    assert.deepEqual(table.botModels,Array(5).fill(astra));
  }
});
