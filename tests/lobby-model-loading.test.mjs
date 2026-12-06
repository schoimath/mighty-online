import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parse} from '../agent-kit/vendor/acorn.mjs';
import metadata from '../agent-kit/model-metadata.js';
import installed from '../agent-kit/registry.js';

test('the lobby reads the labels of every reviewed model without loading any model code', async () => {
  assert.deepEqual(metadata, installed.map(({id,label,description}) => ({id,label,description})));
  const root = new URL('../', import.meta.url);
  const visited = new Set();
  async function visit(url) {
    url.search = '';
    if (visited.has(url.href)) return;
    visited.add(url.href);
    const tree = parse(await readFile(url, 'utf8'), {ecmaVersion:'latest', sourceType:'module'});
    for (const node of tree.body) {
      if (node.source?.value?.startsWith('.')) await visit(new URL(node.source.value, url));
    }
  }
  await visit(new URL('app.js', root));
  const has = path => visited.has(new URL(path, root).href);
  assert.ok(has('agent-kit/model-metadata.js'));
  for (const heavy of ['session.js','lab/table-agents.js','lab/table-memory.js','agent-kit/registry.js']) {
    assert.equal(has(heavy), false, 'Initial lobby must not load '+heavy);
  }
});
