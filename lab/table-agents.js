import agents, {factories} from '../agent-kit/registry.js?v=1.2.20261210205742';
import {checkAgent, invokePolicy, runAgent} from '../agent-kit/protocol.js?v=1.2.20261210205742';
import {compactTurn, expandTurn} from '../agent-kit/compact-turns.mjs?v=1.2.20261210205742';
import {modelRuntime} from '../agent-kit/model-runtime.js?v=1.2.20261210205742';
import {withTableStrategy, tableStrategyView, tablePlayView, modelOutput} from './table-strategy.js?v=1.2.20261210205742';
import {rngFor} from './game.js';
import {contractSearchAction} from './contract-search.js?v=1.2.20261210205742';
import {replayBalancedMemory, balancedTurn} from './table-memory.js';

import {DEFAULT_MODEL, hasSeatMemory} from './model-catalog.js?v=1.2.20261210205742';
export {MODEL_CATALOG, DEFAULT_MODEL, modelForNewHand, modelInfo, isModelId, isSelectableModel, isRandomSeatModel, hasSeatMemory, randomSeatModels, commonModelChoice, modelsForChoice} from './model-catalog.js?v=1.2.20261210205742';

const registered = new Map(agents.map(agent => [checkAgent(agent).id, agent]));
export const isExternalModel = id => factories.has(registered.get(id));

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
