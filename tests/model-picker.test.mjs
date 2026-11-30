import test from 'node:test';
import assert from 'node:assert/strict';
import {MODEL_CATALOG, modelsForChoice, randomSeatModels} from '../lab/table-agents.js';
import {modelLabel, modelSettings, roomModelOption} from '../model-picker.js';
import {roomPreferences} from '../room-preferences.js';

const active = ['astra_62_v3', 'claude_opus55_v3'];
const retired = ['contract_search', 'recurrent_balanced', 'heuristic'];

test('practice and lobby selectors show the two reviewed models plus random', () => {
  for (const html of [modelSettings(), roomModelOption({modelChoice:'heuristic'}, true)]) {
    const values = Array.from(html.matchAll(/<option value="([^"]+)"/g), match => match[1]);
    assert.deepEqual(values, ['random', ...active]);
    assert.match(html, /<option value="random"[^>]* selected>/);
  }
  assert.deepEqual(MODEL_CATALOG.map(model => model.id), active);
  for (const [index, id] of active.entries()) {
    assert.deepEqual(randomSeatModels(() => (index + 0.5) / active.length), Array(5).fill(id));
    assert.deepEqual(modelsForChoice(id), Array(5).fill(id));
  }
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
  for (const id of [...retired, ...active]) {
    const expected = active.includes(id) ? id : 'random';
    for (const settings of [{modelChoice:id}, {models:Array(5).fill(id)}]) {
      saved = settings;
      assert.equal(roomPreferences().modelChoice, expected);
    }
  }
});
