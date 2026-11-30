import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, mkdtemp, mkdir, readFile, rm, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {syncRegistry} from '../agent-kit/sync-registry.mjs';
import {modelFactorySource} from '../agent-kit/model-factory.mjs';
import {modelRuntime} from '../agent-kit/model-runtime.js';

test('the shared catalog includes reviewed model files and invalidates replaced modules', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mighty-model-registry-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const kit = pathToFileURL(dir + sep);
  const options = {kit, version:'1.1.20261129000000'};
  await mkdir(join(dir,'models'));
  await writeFile(join(dir,'package.json'), '{"type":"module"}');
  await copyFile(new URL('../agent-kit/model-runtime.js', import.meta.url), join(dir,'model-runtime.js'));
  await writeFile(join(dir,'cooperative.js'), 'export default "heuristic";');
  await writeFile(join(dir,'models','z.mjs'), 'export default "last";');
  await writeFile(join(dir,'models','a model.js'), 'export default "first";');
  await syncRegistry(options);
  const registry = new URL('registry.js', kit);
  assert.deepEqual((await import(registry)).default, ['heuristic','first','last']);
  await syncRegistry({...options, check:true});
  const old = await readFile(registry, 'utf8');
  await writeFile(join(dir,'models','a model.js'), 'export default "updated";');
  await assert.rejects(syncRegistry({...options, check:true}), /갱신/);
  assert.equal(await readFile(registry, 'utf8'), old);
  await syncRegistry(options);
  assert.deepEqual((await import(registry.href + '?replacement')).default, ['heuristic','updated','last']);
  await unlink(join(dir,'models','z.mjs'));
  await syncRegistry(options);
  assert.deepEqual((await import(registry.href + '?removed')).default, ['heuristic','updated']);
});

test('the checked-in catalog matches the deployable models directory', async () => {
  await syncRegistry({check:true});
});

test('compiling one model preserves local helpers, default binding and private seat state', async () => {
  const body = `
    const __mightyDefault = 'export default';
    let calls = 0;
    export function choose() { return ++calls; }
    export default /* default */ (0, {label:__mightyDefault, choose, read() { return suffix; }});
    const suffix = 'declared after export';
  `;
  const compiled = modelFactorySource(body, 'sample.mjs');
  const {default:create} = await import('data:text/javascript,' + encodeURIComponent('export default ' + compiled));
  const first = create(modelRuntime(10)), second = create(modelRuntime(20));
  assert.equal(first.read(), 'declared after export');
  assert.equal(first.label, 'export default');
  assert.deepEqual([first.choose(), second.choose(), first.choose()], [1,1,2]);
  assert.throws(() => modelFactorySource("import helper from './helper.js'; export default helper;"), {code:'MODEL_IMPORT'});
  assert.throws(() => modelFactorySource('export default {url:import.meta.url}'), /bundle assets/);
});

test('policy-owned random initialization and draws replay from private runtime entropy', async () => {
  const body = `
    const initial = globalThis.crypto.randomUUID();
    export {agent as default};
    const agent = {initial, draw() {
      const bytes = new Uint8Array(4);
      self.crypto.getRandomValues(bytes.subarray(1,3));
      return [Math.random(), globalThis.Math.random(), ...bytes];
    }};
  `;
  const compiled = modelFactorySource(body);
  const {default:create} = await import('data:text/javascript,' + encodeURIComponent('export default ' + compiled));
  const uninterrupted = create(modelRuntime(42)), restarted = create(modelRuntime(42));
  assert.equal(uninterrupted.initial, restarted.initial);
  assert.notEqual(uninterrupted.initial, create(modelRuntime(43)).initial);
  const previous = uninterrupted.draw();
  assert.equal(previous[2], 0);
  assert.equal(previous[5], 0);
  assert.deepEqual(restarted.draw(), previous);
  assert.deepEqual(restarted.draw(), uninterrupted.draw());
});
