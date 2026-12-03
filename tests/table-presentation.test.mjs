import test from 'node:test';
import assert from 'node:assert/strict';
import {DECK, mighty} from '../engine.js';
import {preferredFriendCard} from '../friend-default.js';
import {fanfareSeconds, fillMightyFanfare} from '../mighty-fanfare.js';

test('both preparation screens can use the highest trump outside the thirteen known cards', () => {
  for (const trump of ['S','H','D','C']) {
    const own = new Set();
    assert.equal(preferredFriendCard(trump, own), mighty(trump));
    own.add(mighty(trump));
    assert.equal(preferredFriendCard(trump, own), 'JK');
    own.add('JK');
    for (const rank of ['A','K','Q','J','10','9','8','7','6','5','4','3','2']) {
      assert.equal(preferredFriendCard(trump, own), trump + rank);
      own.add(trump + rank);
    }
    assert.equal(preferredFriendCard(trump, own), undefined);
  }
  assert.equal(preferredFriendCard('N', new Set(['SA','JK'])), undefined);
  assert.equal(preferredFriendCard('S', new Set(['SA','JK'])), 'DA');
  assert.equal(preferredFriendCard('N', new Set(DECK.filter(c => c !== 'JK'))), 'JK');
});

test('the Mighty fanfare has a clear attack, sustained chord, and a silent tail without clipping', () => {
  for (const rate of [22050, 44100, 48000]) {
    const b = new Float32Array(Math.ceil(rate * fanfareSeconds));
    fillMightyFanfare(b, rate);
    assert.ok(b.every(v => Number.isFinite(v) && Math.abs(v) < .98));
    assert.equal(b.at(0), 0);
    assert.equal(b.at(-1), 0);
    const rms = (at, to) => {
      const section = b.slice(Math.round(at * rate), Math.round(to * rate));
      return Math.sqrt(section.reduce((sum,v) => sum + v*v, 0) / section.length);
    };
    assert.ok(rms(.03,.12) > .08 && rms(.30,.47) > .12);
    assert.ok(rms(.77,.87) < rms(.30,.47) / 4);
  }
});

test('Mighty goes through table sound controls and reuses its rendered buffer', async t => {
  const listeners = new Map(), played = [], buffers = [];
  const document = {hidden:false, addEventListener:(name,cb) => listeners.set(name,cb)};
  class AudioContext {
    state = 'running';
    sampleRate = 44100;
    createGain() { return {gain:{}, connect(){}}; }
    createDynamicsCompressor() { return {threshold:{}, knee:{}, ratio:{}, attack:{}, release:{}, connect(){}}; }
    createBuffer(_channels, size, rate) {
      const data = new Float32Array(size), buffer = {duration:size/rate, sampleRate:rate, getChannelData:() => data};
      buffers.push(buffer);
      return buffer;
    }
    createBufferSource() { return {connect(){}, start(){ played.push(this.buffer); }}; }
  }
  const globals = {window:{AudioContext}, document, localStorage:{getItem:() => null,setItem(){}}};
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {configurable:true, value});
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const {playTableSound, toggleSound} = await import('../sound.js');
  listeners.get('click')({isTrusted:true});
  playTableSound('mighty');
  playTableSound('mighty');
  assert.equal(buffers.length, 1);
  assert.deepEqual(played, [buffers[0], buffers[0]]);
  const button = {setAttribute(){}};
  toggleSound(button);
  playTableSound('mighty');
  toggleSound(button);
  document.hidden = true;
  playTableSound('mighty');
  assert.equal(played.length, 2);
});
