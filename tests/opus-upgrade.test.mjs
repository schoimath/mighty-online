import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import agents, {factories} from '../agent-kit/registry.js';
import {runAgent} from '../agent-kit/protocol.js';
import {createLiveEnv} from '../lab/live-game.js';
import {createTableRunner} from '../lab/table-agents.js';
import {modelLabel,modelSettings} from '../model-picker.js';
import supplied from '../agent-kit/models/claude-opus55-v4.1.mjs';

test('the reviewed Opus artifact keeps its identity and is distinguished from v4 in saved games', () => {
  const source = readFileSync(new URL('../agent-kit/models/claude-opus55-v4.1.mjs',import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'),'6d51b39f27746e4376e5c6d337dc81d8434b8f08bb70b4caa2ab469f577e042c');
  const old = agents.find(a => a.id === 'claude_opus55_v4'), current = agents.find(a => a.id === 'opus_v4_1');
  assert.equal(current.label,supplied.label);
  assert.equal(factories.get(current).observationOnly,true);
  assert.notEqual(factories.get(current),factories.get(old));
  assert.equal(modelLabel(old.id),'Claude Opus 5.5 v4');
  assert.equal(modelLabel(current.id),'Claude Opus 5.5 v4.1');
  assert.match(modelSettings(old.id),/value="opus_v4_1"[^>]* selected>Claude Opus 5\.5 v4\.1</);
});

test('the compiled Opus policy agrees with the supplied file, including after a worker or Edge restart', () => {
  const env=createLiveEnv({seed:147}), warm=createTableRunner(), memories=new Map();
  function compare() {
    const seat=env.turn,view=env.observe(seat),seed=2100+seat,modelId=supplied.id;
    const memory=memories.get(seat);
    const expected=runAgent(supplied,view,seed);
    const a=warm({view,seed,modelId,memory}), b=createTableRunner()({view,seed,modelId,memory:structuredClone(memory)});
    for (const r of [a,b]) {
      assert.deepEqual(r.action,expected);
      assert.equal(r.memory.modelId,modelId);
      assert.deepEqual(r.memory.turns,[]);
    }
    memories.set(seat,a.memory);
    return expected;
  }
  compare(); env.step({type:'bid',suit:'H',points:14});
  for(let i=0;i<4;i++)env.step({type:'pass'});
  for(const phase of ['discard','friend']) {assert.equal(env.observe(env.turn).phase,phase);env.step(compare());}
  for(let i=0;i<11;i++) {assert.equal(env.observe(env.turn).phase,'play');env.step(compare());}
});
