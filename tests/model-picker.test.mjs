import test from 'node:test';
import assert from 'node:assert/strict';
import {MODEL_CATALOG, modelsForChoice, randomSeatModels} from '../lab/table-agents.js';
import {modelLabel, modelSettings, roomModelOption} from '../model-picker.js';
import {roomPreferences} from '../room-preferences.js';

const v3 = ['astra_62_v3', 'claude_opus55_v3'];
const v4 = ['astra_62_v4_4_1', 'opus_v4_3'];
const active = [...v3, ...v4];
const retired = ['contract_search', 'recurrent_balanced', 'heuristic'];

test('practice and lobby allow manual v3 and v4 picks while random assigns only v4', () => {
  for (const html of [modelSettings(), roomModelOption({modelChoice:'heuristic'}, true)]) {
    const values = Array.from(html.matchAll(/<option value="([^"]+)"/g), match => match[1]);
    assert.equal(values[0], 'random');
    assert.deepEqual(values.slice(1).sort(), [...active].sort());
    assert.match(html, /<option value="random"[^>]* selected>/);
  }
  assert.deepEqual(MODEL_CATALOG.map(model => model.id).sort(), [...active].sort());
  for (const id of active) assert.deepEqual(modelsForChoice(id), Array(5).fill(id));
  const draws = [0, 0.5, 0.999999, 0.1, 0.7];
  assert.deepEqual(randomSeatModels(() => draws.shift()), [v4[0], v4[1], v4[1], v4[0], v4[1]]);
  for (const id of retired) {
    assert.throws(() => modelsForChoice(id));
    assert.notEqual(modelLabel(id), '알 수 없는 모델');
  }
});

test('old browser settings migrate to random and current choices persist', t => {
  let saved;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = {getItem:() => JSON.stringify(saved)};
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:storage});
  t.after(() => original ? Object.defineProperty(globalThis, 'localStorage', original) : delete globalThis.localStorage);
  for (const id of [...retired, ...active, 'astra_62_v4', 'astra_62_v4_1', 'astra_62_v4_3', 'astra_62_v4_4', 'claude_opus55_v4','opus_v4_1']) {
    const expected = ['astra_62_v4','astra_62_v4_1','astra_62_v4_3','astra_62_v4_4'].includes(id) ? v4[0] : ['claude_opus55_v4','opus_v4_1'].includes(id) ? v4[1] : active.includes(id) ? id : 'random';
    for (const settings of [{modelChoice:id}, {models:Array(5).fill(id)}]) {
      saved = settings;
      assert.equal(roomPreferences().modelChoice, expected);
    }
  }
});
