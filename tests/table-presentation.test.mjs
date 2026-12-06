import test from 'node:test';
import assert from 'node:assert/strict';
import {DECK, mighty} from '../engine.js';
import {preferredFriendCard} from '../friend-default.js';
import {fanfareSeconds, fillMightyFanfare} from '../mighty-fanfare.js';
import {cardFace, playedCardMarkup} from '../table-card-face.js';
import {seatPile} from '../score-ui.js';

test('table and review use seat-relative card faces for Mighty, a called suit and a Joker call', () => {
  const player = {seat:3, name:'<손님>', master:'DA'};
  const master = playedCardMarkup({seat:1, card:'DA'}, player);
  assert.ok(master.includes(cardFace('DA')));
  assert.match(master, /g-played-3" data-play-seat="1"/);
  assert.match(master, /&lt;손님&gt; · 다이아몬드 에이스 · 마이티/);
  assert.doesNotMatch(master, /<손님>/);
  const joker = playedCardMarkup({seat:3,card:'JK',suit:'H'},{...player,freeJoker:true});
  assert.match(joker, /g-played-0/);
  assert.match(joker, /g-joker-play/);
  assert.match(joker, /♥<\/span> 요구/);
  const call = playedCardMarkup({seat:4,card:'C3',jokerCall:true},{...player,called:true});
  assert.match(call, /g-joker-call-play/);
});

test('live piles stay covered by default and review exposes only the projected cards', () => {
  const view = {phase:'play',declarer:1,friend:4,bid:{suit:'H'},captured:[[],['SA'],[],['DQ'],['HK']]};
  assert.doesNotMatch(seatPile(view,1), /data-score-card|획득 점수/);
  assert.doesNotMatch(seatPile(view,4), /data-score-card|획득 점수/);
  assert.match(seatPile(view,3), /data-score-card="DQ"/);
  assert.match(seatPile(view,1,{covered:false}), /data-score-card="SA"/);
  assert.match(seatPile(view,4,{covered:true}), /덮은 점수 카드/);
});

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

test('the optimized horn and drum mix keeps the original samples at the attack, chord and tail', () => {
  const times = [.048, .18, .30, .35, .80];
  for (const [rate, reference] of [
    [22050, [-.137282282, .108034022, .046327140, -.074220262, .006040429]],
    [44100, [-.134729460, .114408411, .047188219, -.077268645, .005927453]],
    [48000, [-.136031747, .111019440, .046067324, -.073401794, .006789804]]
  ]) {
    const samples = new Float32Array(Math.ceil(rate * fanfareSeconds));
    fillMightyFanfare(samples, rate);
    times.forEach((time,i) => assert.ok(Math.abs(samples[Math.round(time * rate)] - reference[i]) < 2e-7));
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
