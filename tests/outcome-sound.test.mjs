import test from 'node:test';
import assert from 'node:assert/strict';

let caseId = 0;
async function setup(t, {off=false}={}) {
  const sources=[], handlers={};
  class Audio {
    state='running'; sampleRate=22050; currentTime=4;
    createGain() { return {gain:{},connect(){}}; }
    createDynamicsCompressor() { return {threshold:{},knee:{},ratio:{},attack:{},release:{},connect(){}}; }
    createBuffer(_,length,rate) {
      const channel=new Float32Array(length);
      return {duration:length/rate,sampleRate:rate,getChannelData:()=>channel};
    }
    createBufferSource() {
      const source={playbackRate:{},connect(){},start:(at=this.currentTime)=>sources.push({buffer:source.buffer,at}),disconnect(){}};
      return source;
    }
  }
  const globals={window:{AudioContext:Audio},document:{hidden:false,addEventListener:(name,cb)=>{handlers[name]=cb;}},
    localStorage:{getItem:()=>off?'off':'on',setItem(){}}};
  for (const [key,value] of Object.entries(globals)) {
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(original) Object.defineProperty(globalThis,key,original); else delete globalThis[key];});
  }
  const api=await import('../sound.js?outcome='+caseId++);
  return {sources,...api,unlock:()=>handlers.click({isTrusted:true})};
}
const result = (won,seat,friend=2) => ({phase:'result',seat,bid:{suit:'S'},result:{declarer:0,friend,won}});

test('personal cues match the result headline for declarer, friend, opposition, and the original settlement seat',async t=>{
  const a=await setup(t); a.unlock();
  a.playTableSound('victory'); a.playTableSound('defeat');
  const [win,loss]=a.sources.splice(0);
  for (const [sideWon,seat,friend,settlementSeat,expected] of [
    [true,0,2,undefined,win],[true,2,2,undefined,win],[true,1,2,undefined,loss],
    [false,0,2,undefined,loss],[false,2,2,undefined,loss],[false,4,2,undefined,win],
    [false,2,null,undefined,win],[true,-1,2,0,win],[true,-1,2,1,loss]
  ]) {
    a.playRoundResultSound('play',result(sideWon,seat,friend),settlementSeat,null);
    assert.equal(a.sources.length,1); assert.equal(a.sources.pop().buffer,expected.buffer);
  }
  assert.notDeepEqual(win.buffer.getChannelData(0),loss.buffer.getChannelData(0));
  for (const {buffer} of [win,loss]) {
    const samples=buffer.getChannelData(0);
    assert.equal(samples[0],0); assert.equal(samples.at(-1),0);
    assert.ok(samples.every(s=>Number.isFinite(s) && Math.abs(s)<1));
    assert.ok(samples.some(s=>Math.abs(s)>.35));
  }
});

test('result repaint, re-open, an ordinary live view and regular spectators stay quiet',async t=>{
  const a=await setup(t); a.unlock();
  const final=result(false,0);
  a.playRoundResultSound(undefined,final,undefined,'backrun');
  a.playRoundResultSound('result',final,undefined,'backrun');
  a.playRoundResultSound('play',{...final,phase:'play'},undefined,'backrun');
  a.playRoundResultSound('play',result(true,-1),undefined,null);
  assert.equal(a.sources.length,0);
  a.playRoundResultSound('play',result(true,-1),undefined,'run');
  assert.equal(a.sources.length,1);
});

test('a setting or sweep finishes before the personal cue, and no sound bypasses mute, hidden tab or autoplay',async t=>{
  const a=await setup(t,{off:true}), final=result(true,0);
  a.unlock(); a.playRoundResultSound('play',final,undefined,'run');
  assert.equal(a.sources.length,0);
  a.toggleSound({setAttribute(){}}); a.unlock(); document.hidden=true;
  a.playRoundResultSound('play',final,undefined,'run');
  assert.equal(a.sources.length,0);
  document.hidden=false;
  a.playTableSound('setting');
  a.playRoundResultSound('play',final,undefined,'run');
  assert.equal(a.sources.length,3);
  for(let i=1;i<3;i++) assert.ok(a.sources[i].at >= a.sources[i-1].at+a.sources[i-1].buffer.duration);
});

test('before the first user gesture a result does not create an audio source',async t=>{
  const a=await setup(t);
  a.playRoundResultSound('play',result(true,1),undefined,null);
  a.unlock(); assert.equal(a.sources.length,0);
});
