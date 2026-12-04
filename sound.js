import {fanfareSeconds, fillMightyFanfare} from "./mighty-fanfare.js";
import {handOutcome} from "./score-ui.js";

const AudioEngine = window.AudioContext || window.webkitAudioContext;
const storageKey = "mighty-sound";
let enabled = true;
try { enabled = localStorage.getItem(storageKey) !== "off"; } catch {}

let context;
let output;
let resuming;
let lastLanding = -Infinity;
let resultAccentEnd = 0;
const buffers = new Map();
const tableGain = .34;
const chimes = {
  setting: [293.66, 440],
  run: [392, 493.88, 587.33],
  backrun: [523.25, 392, 329.63],
  jokerCall: [698.46, 932.33]
};

// Each note gives its onset, duration, frequency and relative level.
const verdictNotes = {
  victory: [[0,.25,293.66,.58],[.115,.25,369.99,.54],[.235,.30,440,.54],
    [.40,.59,587.33,.65],[.40,.51,369.99,.27],[.40,.53,293.66,.25]],
  defeat: [[0,.33,349.23,.55],[.20,.35,311.13,.48],
    [.43,.60,261.63,.56],[.43,.52,155.56,.24],[.43,.57,196,.19]]
};

function verdictSound(kind) {
  const notes = verdictNotes[kind], bright = kind === "victory", rate = context.sampleRate;
  const duration = Math.max(...notes.map(([at, length]) => at + length));
  const buffer = context.createBuffer(1, Math.ceil(duration * rate), rate);
  const samples = buffer.getChannelData(0);
  for (const [at, length, hz, level] of notes) {
    const start = Math.round(at * rate), end = Math.min(samples.length, Math.round((at + length) * rate));
    for (let i = start; i < end; i++) {
      const t = (i - start) / rate, phase = 2 * Math.PI * hz * t;
      const envelope = Math.min(1, t / (bright ? .009 : .024), (end-1-i) / (rate * .08));
      const fundamental = Math.sin(phase) * Math.exp(-t / (bright ? .24 : .29));
      const harmonics = (.22 * Math.sin(2 * phase) + (bright ? .13 : .035) * Math.sin(3 * phase)) * Math.exp(-t / .095);
      samples[i] += .75 * level * envelope * (fundamental + harmonics);
    }
  }
  return buffer;
}

const cues = {
  deal: {duration: .20, strokes: [0, .045, .093], decay: .019, tone: 125, tap: .10},
  play: {duration: .105, strokes: [0], decay: .014, tone: 150, tap: .46},
  ruff: {duration: .24, strokes: [0, .032, .046], decay: .021, tone: 190, tap: .24},
  joker: {duration: .42, strokes: [0], decay: .012, tone: 150, tap: .25},
  collect: {duration: .23, strokes: [0, .065], decay: .038, tone: 105, tap: .12}
};

function paperSound(cue) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.ceil(rate * cue.duration), rate);
  const samples = buffer.getChannelData(0);
  const fastMix = 1 - Math.exp(-2 * Math.PI * 3600 / rate);
  const slowMix = 1 - Math.exp(-2 * Math.PI * 750 / rate);
  let fast = 0, slow = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const noise = Math.random() * 2 - 1;
    fast += fastMix * (noise - fast);
    slow += slowMix * (noise - slow);
    let envelope = 0;
    for (const start of cue.strokes) {
      const age = t - start;
      if (age >= 0) envelope += Math.min(1, age / .004) * Math.exp(-age / cue.decay);
    }
    const tap = cue.tap * Math.sin(2 * Math.PI * cue.tone * t) * Math.exp(-t / .035);
    const endFade = Math.min(1, (samples.length - 1 - i) / (rate * .008));
    samples[i] = envelope * (fast - slow + tap) * endFade;
  }
  return buffer;
}

function makeSound(kind) {
  if (kind === "victory" || kind === "defeat") return verdictSound(kind);
  if (kind === "mighty") {
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.ceil(fanfareSeconds * rate), rate);
    fillMightyFanfare(buffer.getChannelData(0), rate);
    return buffer;
  }
  const notes = chimes[kind];
  if (notes) {
    const rate = context.sampleRate;
    const spacing = .115, sustain = .36;
    const buffer = context.createBuffer(1, Math.ceil(rate * ((notes.length - 1) * spacing + sustain)), rate);
    const samples = buffer.getChannelData(0);
    for (const [index, note] of notes.entries()) {
      const start = Math.round(index * spacing * rate);
      const end = Math.min(samples.length, start + Math.round(sustain * rate));
      for (let i = start; i < end; i++) {
        const t = (i - start) / rate, phase = 2 * Math.PI * note * t;
        const envelope = Math.min(1, t / .007, (end - i) / (rate * .04)) * Math.exp(-t / .11);
        samples[i] += envelope * (.48 * Math.sin(phase) + .09 * Math.sin(2 * phase));
      }
    }
    return buffer;
  }
  if (kind === "bid" || kind === "pass") {
    // Bids start at C4. A pass is a shorter, softer E3 at every contract.
    const pass = kind === "pass";
    const duration = pass ? .23 : .40;
    const frequency = pass ? 164.81 : 261.63;
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.ceil(rate * duration), rate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      const t = i / rate;
      const phase = 2 * Math.PI * frequency * t;
      const envelope = Math.min(1, t / .006, (duration - t) / .035) * (pass ? .73 : 1);
      samples[i] = envelope * (.62 * Math.sin(phase) * Math.exp(-t / .115)
        + .23 * Math.sin(2 * phase) * Math.exp(-t / .073)
        + .10 * Math.sin(3 * phase) * Math.exp(-t / .042));
    }
    return buffer;
  }
  const buffer = paperSound(cues[kind]);
  if (kind === "joker") {
    // The card flick leads into two grace notes and a longer, lower pluck.
    const samples = buffer.getChannelData(0), rate = buffer.sampleRate;
    for (const [onset, note, decay] of [[.012, 659.25, .032], [.066, 622.25, .032], [.124, 493.88, .078]]) {
      const start = Math.round(onset * rate);
      for (let i = start; i < samples.length; i++) {
        const t = (i - start) / rate, phase = 2 * Math.PI * note * t;
        const envelope = Math.min(1, t / .003, (samples.length - 1 - i) / (rate * .012)) * Math.exp(-t / decay);
        samples[i] += envelope * (.50 * Math.sin(phase) + .15 * Math.sin(3 * phase) * Math.exp(-t / .022));
      }
    }
    return buffer;
  }
  if (kind !== "ruff") return buffer;
  // A short paper flick lands on a lower, resonant table knock.
  const samples = buffer.getChannelData(0);
  const impact = Math.round(.032 * buffer.sampleRate);
  for (let i = impact; i < samples.length; i++) {
    const t = (i - impact) / buffer.sampleRate;
    const phase = 2 * Math.PI * (119 * t + 3.6 * (1 - Math.exp(-t / .021)));
    const envelope = Math.min(1, t / .002) * Math.exp(-t / .040);
    samples[i] += envelope * (.75 * Math.sin(phase) + .19 * Math.sin(2.43 * phase));
  }
  return buffer;
}

function setVolume() {
  if (output) output.gain.value = enabled && !document.hidden ? tableGain : 0;
}

function unlock() {
  if (!AudioEngine || !enabled || document.hidden) return;
  try {
    if (!context) {
      context = new AudioEngine();
      output = context.createGain();
      // Keep overlapping card landings below full scale.
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0;
      limiter.release.value = .12;
      output.connect(limiter);
      limiter.connect(context.destination);
      setVolume();
    }
    if (context.state !== "running" && !resuming) {
      resuming = context.resume().catch(() => {}).finally(() => { resuming = null; });
    }
  } catch { /* A device without audio can still play the game. */ }
}

// Join and practice both start with a user gesture, before the table is mounted.
for (const type of ["pointerup", "click", "keydown"]) {
  document.addEventListener(type, event => { if (event.isTrusted) unlock(); }, {capture: true, passive: true});
}
document.addEventListener("visibilitychange", setVolume);

export function soundControl(button) {
  button.disabled = !AudioEngine;
  button.setAttribute("aria-pressed", String(Boolean(AudioEngine) && enabled));
  button.title = !AudioEngine ? "이 브라우저에서는 효과음을 지원하지 않습니다." : enabled ? "효과음 끄기" : "효과음 켜기";
}

export function toggleSound(button) {
  enabled = !enabled;
  try { localStorage.setItem(storageKey, enabled ? "on" : "off"); } catch {}
  if (enabled) unlock();
  setVolume();
  soundControl(button);
}

export function playTableSound(kind, bid) {
  if (!enabled || document.hidden || !context || !output) return;
  if (context.state !== "running") {
    // Starting practice can mount the table in the same click that unlocks audio.
    const requestedAt = performance.now();
    resuming?.then(() => {
      if (context.state === "running" && performance.now() - requestedAt < 180) playTableSound(kind, bid);
    });
    return;
  }
  if (kind === "play") {
    const now = performance.now();
    if (now - lastLanding < 45) return;
    lastLanding = now;
  }
  if (!buffers.has(kind)) buffers.set(kind, makeSound(kind));
  const source = context.createBufferSource();
  source.buffer = buffers.get(kind);
  if (kind === "bid") {
    const semitones = 2 * (bid.points - 13) + Number(bid.suit === "N");
    source.playbackRate.value = 2 ** (semitones / 12);
  }
  source.connect(output);
  source.onended = () => source.disconnect();
  // An immediate verdict can arrive with both a setting declaration and a sweep.
  // Keep the distinct musical cues intelligible, without delaying the UI.
  const sweep = kind === "run" || kind === "backrun";
  if (sweep || kind === "victory" || kind === "defeat") {
    const now = context.currentTime, when = resultAccentEnd > now ? resultAccentEnd + .035 : now;
    if (sweep) resultAccentEnd = when + source.buffer.duration;
    source.start(when);
  } else {
    if (kind === "setting") resultAccentEnd = context.currentTime + source.buffer.duration;
    source.start();
  }
}

// Called at the displayed result, after the final trick has left the board.
// Mounting an already-finished hand or repainting it should stay quiet.
export function playRoundResultSound(previousPhase, view, settlementSeat, sweep) {
  if (!previousPhase || previousPhase === "result" || view.phase !== "result" || !view.result) return;
  if (sweep) playTableSound(sweep);
  const {won} = handOutcome(view.result, settlementSeat ?? view.seat, view.bid.suit, sweep);
  if (won !== null) playTableSound(won ? "victory" : "defeat");
}
