import assert from 'node:assert/strict';
import test from 'node:test';
import agents, {factories} from '../agent-kit/registry.js';
import {isModelId, isSelectableModel, modelsForChoice} from '../lab/table-agents.js';
import {HostSession} from '../session.js';
import {chipManifest} from '../chip-play.js';
import {createGame, getSpectatorView} from '../table-deal.js';
import {chipManifestDigest} from '../supabase/functions/chip-hand/hand.js';
import {beginOffer} from '../supabase/functions/public-lobby/deals.js';

const old = 'astra_62_v4', updated = 'astra_62_v4_1', opus = 'claude_opus55_v4';
const previous = [old, opus, opus, old, opus], next = [updated, opus, opus, updated, opus];

test('both Astra engines retain their own factory while only the patch is offered for new hands', () => {
  const legacy = agents.find(a => a.id === old), current = agents.find(a => a.id === updated);
  assert.equal(legacy?.label, '아스트라 6.2 v4');
  assert.equal(current?.label, '아스트라 6.2 v4.1');
  for (const model of [legacy, current]) {
    assert.equal(factories.get(model)?.observationOnly, true);
    assert.equal(isModelId(model.id), true);
  }
  assert.notEqual(factories.get(legacy), factories.get(current));
  assert.equal(isSelectableModel(old), false);
  assert.equal(isSelectableModel(updated), true);
  assert.deepEqual(modelsForChoice(old), Array(5).fill(updated));
});

test('upgrading a saved random lineup preserves each Opus seat and leaves manual v3 choices alone', () => {
  const room = HostSession.restore(new HostSession('host', undefined, previous).handoffState());
  assert.equal(room.modelChoice, 'random');
  assert.equal(room.prepareSelectableModels(), true);
  assert.deepEqual(room.plannedTable().models, next);
  const revision = room.revision;
  assert.equal(room.prepareSelectableModels(), false);
  assert.equal(room.revision, revision);
  for (const id of ['astra_62_v3','claude_opus55_v3']) {
    const stable = new HostSession('host', undefined, Array(5).fill(id));
    assert.equal(stable.prepareSelectableModels(), false);
    assert.deepEqual(stable.plannedTable().models, Array(5).fill(id));
  }
});

test('an outstanding offer and a restored live hand retain v4 until a fresh offer after settlement', async () => {
  const room = new HostSession('host', undefined, previous);
  const owner = crypto.randomUUID(), accounts = new Map([[null,owner]]);
  const spec = chipManifest(room.plannedTable(), 'PUB001', owner, accounts);
  const committed = await chipManifestDigest(spec);
  const state = {roomCode:'PUB001',host:'host',members:{host:{accountId:owner}},offer:{spec,status:'starting',manifest:committed}};
  beginOffer(state, room, 10);
  assert.deepEqual(state.offer.spec.models, previous);
  assert.deepEqual(room.botModels, previous);
  assert.equal(await chipManifestDigest(state.offer.spec), committed);

  const publicGame = getSpectatorView(createGame({rules:spec.rules,firstSeat:spec.firstSeat}));
  const packet = {handId:spec.handId,revision:0,publicGame,bots:spec.seats.map(id => id === null)};
  room.startChipHand(packet);
  const restored = HostSession.restore(room.handoffState());
  assert.equal(restored.prepareSelectableModels(), false);
  assert.deepEqual(restored.botModels, previous);
  restored.syncChipHand({...packet,revision:1,publicGame:{...publicGame,phase:'result',turn:null,
    bid:{seat:0,points:15,suit:'H'},declarer:0,friend:null,friendKnown:true,
    result:{won:true,points:15,target:15,declarer:0,friend:null}}});
  state.offer = null;
  beginOffer(state, restored, 20);
  assert.deepEqual(state.offer.spec.models, next);
  assert.notEqual(state.offer.spec.handId, spec.handId);
  assert.deepEqual(spec.models, previous);
  assert.equal(await chipManifestDigest(spec), committed);
});
