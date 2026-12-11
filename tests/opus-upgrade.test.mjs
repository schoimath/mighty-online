import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import agents, {factories} from '../agent-kit/registry.js';
import {runAgent} from '../agent-kit/protocol.js';
import {createLiveEnv} from '../lab/live-game.js';
import {createTableRunner} from '../lab/table-agents.js';
import {modelLabel,modelSettings} from '../model-picker.js';
import supplied from '../agent-kit/models/opus-v4.3.mjs';

test('the reviewed Opus artifact keeps its identity and is distinguished from v4 in saved games', () => {
  const source = readFileSync(new URL('../agent-kit/models/opus-v4.3.mjs',import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'),'c3729564356289a3d13a5395b4e9a3e228d64aa5f7d5b470e14aac14ad672b10');
  const old = agents.find(a => a.id === 'opus_v4_1'), current = agents.find(a => a.id === 'opus_v4_3');
  assert.equal(current.label,supplied.label);
  assert.equal(factories.get(current).observationOnly,true);
  assert.notEqual(factories.get(current),factories.get(old));
  assert.equal(modelLabel(old.id),'Opus 5.5 v4.1');
  assert.equal(modelLabel(current.id),'Opus-v4.3');
  assert.match(modelSettings(old.id),/value="opus_v4_3"[^>]* selected>Opus-v4\.3</);
  assert.doesNotMatch(modelSettings().replace(/<[^>]*>/g,''),/Claude/i);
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
  while(!env.done) {assert.equal(env.observe(env.turn).phase,'play');env.step(compare());}
});
