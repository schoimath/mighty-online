import agents, {factories} from '../agent-kit/registry.js?v=1.2.20261206231908';
import {checkAgent, invokePolicy, runAgent} from '../agent-kit/protocol.js?v=1.2.20261206231908';
import {compactTurn, expandTurn} from '../agent-kit/compact-turns.mjs?v=1.2.20261206231908';
import {modelRuntime} from '../agent-kit/model-runtime.js?v=1.2.20261206231908';
import {withTableStrategy, tableStrategyView, tablePlayView, modelOutput} from './table-strategy.js?v=1.2.20261206231908';
import {rngFor} from './game.js';
import {contractSearchAction} from './contract-search.js?v=1.2.20261206231908';
import {replayBalancedMemory, balancedTurn} from './table-memory.js';

// Existing hand manifests keep the model that was assigned at the deal.
const knownModels = [
  {id:'contract_search', label:'공약 탐색형', description:'주공이 바닥 세 장을 본 뒤 가능한 공약의 개인 정산을 모의 대국으로 비교합니다.'},
  {id:'recurrent_balanced', label:'기억형 · 균형', description:'앞선 수를 기억하고, 탐색이 도움이 된다고 학습한 차례에는 여러 카드를 냈을 때의 결과를 비교합니다.'},
];
export const MODEL_CATALOG = [];
const registered = new Map();
// Retain the original factory for signed hands. Upgrade only when choosing
// a lineup for a new hand, before any participant approves its manifest.
const currentAstra = 'astra_62_v4_3';
export const modelForNewHand = id => id === 'astra_62_v4' || id === 'astra_62_v4_1' ? currentAstra : id;
for (const agent of agents) {
  const {id, label, description} = checkAgent(agent);
  if (knownModels.some(model => model.id === id)) throw new Error('중복된 AI 모델 ID: ' + id);
  registered.set(id, agent);
  const model = {id, label, description};
  knownModels.push(model);
  if (id !== 'heuristic' && modelForNewHand(id) === id) MODEL_CATALOG.push(model);
}
const randomModelIds = [currentAstra, 'claude_opus55_v4'].filter(id => registered.has(id));
export const DEFAULT_MODEL = MODEL_CATALOG[0]?.id ?? 'heuristic';
export const modelInfo = id => knownModels.find(model => model.id === id);
export const isModelId = id => Boolean(modelInfo(id));
export const isSelectableModel = id => MODEL_CATALOG.some(model => model.id === id);
export const isRandomSeatModel = id => randomModelIds.includes(id);
export const hasSeatMemory = id => id === 'recurrent_balanced';
export const isExternalModel = id => factories.has(registered.get(id));

export function randomSeatModels(random = Math.random) {
  if (!randomModelIds.length) throw new Error('랜덤으로 배정할 AI 모델이 없습니다.');
  return Array.from({length:5}, () => randomModelIds[Math.floor(random() * randomModelIds.length)]);
}

export function commonModelChoice(models) {
  const first = modelForNewHand(models?.[0]);
  return Array.isArray(models) && models.length === 5 && isSelectableModel(first) &&
    Array.from(models).every(id => modelForNewHand(id) === first) ? first : 'random';
}

export function modelsForChoice(choice) {
  choice = modelForNewHand(choice);
  if (choice === 'random') return randomSeatModels();
  if (!isSelectableModel(choice)) throw new Error('전체 AI 모델을 확인해 주세요.');
  return Array(5).fill(choice);
}

export function memoryForReplacement(id, seatHistory) {
  return hasSeatMemory(id) ? replayBalancedMemory(seatHistory) : null;
}

function chooseModelTurn(modelId, view, rng, memory, recurrentTurn) {
  switch (modelId) {
    case 'contract_search': return {action:contractSearchAction(view, rng)};
    case 'recurrent_balanced': return recurrentTurn(view, rng, memory);
    default: throw new Error('지원하지 않는 AI 모델입니다.');
  }
}

// Keep at most the latest instance per seat in one worker/request. Only an
// accepted token can reuse it; retries, stale replies and worker restarts
// reconstruct the same private state from the caller's committed history.
export function createTableRunner() {
  const instances = new Map();
  return request => decideTableTurn(request, balancedTurn, instances);
}

function externalTurn(factory, modelId, view, turnSeed, previous, instances) {
  const seat = view.seat;
  const memory = previous?.modelId === modelId && previous.seat === seat ? previous : null;
  const seed = memory?.seed ?? turnSeed;
  const cached = instances?.get(seat);
  // Always remove a borrowed instance before running user code. A throw may
  // have changed its closure even when no proposal is committed.
  instances?.delete(seat);
  let agent;
  if (memory && cached && cached.token === memory.token) agent = cached.agent;
  else {
    agent = factory(modelRuntime(seed));
    for (const saved of memory?.turns ?? []) {
      const record = JSON.parse(saved);
      invokePolicy(agent, record.format ? expandTurn(record) : record);
    }
  }
  const turns = factory.observationOnly ? [] : [...(memory?.turns ?? [])];
  const action = runAgent(agent, view, turnSeed, factory.observationOnly ? undefined : input => {
    // PostgreSQL JSONB can reorder object keys. Preserve the original callback
    // order for policies that enumerate fields when reconstructing features.
    turns.push(JSON.stringify(input.observations ? compactTurn(input) : input));
  });
  const token = crypto.randomUUID();
  instances?.set(seat, {token, agent});
  return {action, memory:{modelId, seat, seed, token, turns}};
}

// The host commits a worker's proposed memory only after accepting the move.
export function decideTableTurn({modelId = DEFAULT_MODEL, view, seed, memory}, recurrentTurn = balancedTurn, instances) {
  if (view.choices.misdeal) {
    return {action:{type:'misdeal', dealNo:view.dealNo}, memory};
  }
  const turnSeed = seed ?? crypto.getRandomValues(new Uint32Array(1))[0];
  const agent = registered.get(modelId);
  if (agent) {
    const factory = factories.get(agent);
    try {
      if (factory) return externalTurn(factory, modelId, view, turnSeed, memory, instances);
      return {action:runAgent(agent, view, turnSeed)};
    } catch (error) {
      if (modelId === 'heuristic') throw error;
      console.warn('AI 선택 실패, 협력형이 이번 수를 대신합니다.', modelId);
      return {action:runAgent(registered.get('heuristic'), view, turnSeed), ...(factory ? {memory:memory ?? null} : {})};
    }
  }
  // The bundled models keep their private search RNG and recurrent state.
  // The S/P boundary sees the same seat projection as an installed module.
  let decision;
  function choose(observation) {
    decision = withTableStrategy(observation, table => chooseModelTurn(modelId, table, rngFor(turnSeed), memory, recurrentTurn));
    return decision.action;
  }
  const native = {id:modelId,
    selectContractAction(R, observations, situation) {
      return modelOutput(choose(tableStrategyView(R, observations, situation)));
    },
    pickCardToPlay(R, observations) {
      return modelOutput(choose(tablePlayView(R, observations)));
    }
  };
  const action = runAgent(native, view, turnSeed);
  return {...decision, action};
}
