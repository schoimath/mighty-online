// Local only. Compare the full-view protocol with conditional reads on the
// same five-person room for two simulated minutes at the live lobby cadence.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {operateLobby} from '../supabase/functions/public-lobby/lobby.js';

const id = index => '00000000-0000-4000-8000-' + String(index).padStart(12,'0');
let row, now, operations = 0;
const api = {
  read:async () => JSON.parse(JSON.stringify(row)),
  canPlay:async () => {}, activeHand:async () => null, chips:{},
  commit:async p => {
    assert.equal(row.revision,p.p_revision);
    row = {state:p.p_state,roomId:p.p_room_id,revision:row.revision+1};
    return {applied:true,revision:row.revision};
  }
};
function send(i,op,fields) {
  return operateLobby({op,slot:1,credential:i.toString(16).padStart(64,'0'),name:'회원'+i,
    requestId:id(++operations+100),roomId:row.roomId,...fields},id(i),api,()=>now);
}
now = 1000; row = {roomId:null,revision:0,state:null};
for (let i=1;i<=5;i++) await send(i,'join',{preferences:{modelChoice:'astra_62_v4_1'}});
const fixture = JSON.stringify(row);
const nativeClone = globalThis.structuredClone;
let copies = 0;
globalThis.structuredClone = (...args) => { copies++; return nativeClone(...args); };

async function simulate(compact) {
  now = 1000; row = JSON.parse(fixture);
  // The seat has already received the full current edition and chat cursor.
  let version = row.revision, bytes = 0, shorter = 0, total = 0;
  const start = performance.now(), beforeCopies = copies;
  for (let burst=0;burst<50;burst++) {
    now += 2400;
    const r = await send(1,'poll',{after:0,...(compact ? {knownVersion:version} : {})});
    bytes += Buffer.byteLength(JSON.stringify(r));
    shorter += Number(r.unchanged === true);
    version = r.version;
    total++;
  }
  return {ms:performance.now()-start,bytes,shorter,total,copies:copies-beforeCopies};
}
await simulate(false); await simulate(true);
const samples = [[],[]];
for (let run=0;run<9;run++) {
  for (const mode of (run % 2 ? [1,0] : [0,1])) samples[mode].push(await simulate(Boolean(mode)));
}
for (const [i,list] of samples.entries()) {
  const sample = list.sort((a,b)=>a.ms-b.ms)[4];
  console.log(i ? 'Conditional reads' : 'Full views',JSON.stringify(sample));
}
globalThis.structuredClone = nativeClone;
