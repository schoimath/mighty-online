// Build-time metadata keeps model weights out of browsers that never run an AI.
import metadata from '../agent-kit/model-metadata.js?v=1.2.20261211211518';

// Existing hand manifests keep the model that was assigned at the deal.
const knownModels = [
  {id:'contract_search', label:'공약 탐색형', description:'주공이 바닥 세 장을 본 뒤 가능한 공약의 개인 정산을 모의 대국으로 비교합니다.'},
  {id:'recurrent_balanced', label:'기억형 · 균형', description:'앞선 수를 기억하고, 탐색이 도움이 된다고 학습한 차례에는 여러 카드를 냈을 때의 결과를 비교합니다.'},
];
export const MODEL_CATALOG = [];
// Retain the original factory for signed hands. Upgrade only when choosing
// a lineup for a new hand, before any participant approves its manifest.
const currentAstra = 'astra_62_v4_4_1';
const currentOpus = 'opus_v4_3';
const retiredOpus = new Set(['claude_opus55_v4','opus_v4_1']);
const retiredAstra = new Set(['astra_62_v4','astra_62_v4_1','astra_62_v4_3','astra_62_v4_4']);
export const modelForNewHand = id => retiredAstra.has(id) ? currentAstra :
  retiredOpus.has(id) ? currentOpus : id;
for (const {id, label, description} of metadata) {
  if (knownModels.some(model => model.id === id)) throw new Error('중복된 AI 모델 ID: ' + id);
  const model = {id, label:id === 'opus_v4_1' ? 'Opus 5.5 v4.1' : label.replace(/^Claude\s+/i,''), description};
  knownModels.push(model);
  if (id !== 'heuristic' && modelForNewHand(id) === id) MODEL_CATALOG.push(model);
}
const randomModelIds = [currentAstra, currentOpus].filter(id => metadata.some(entry => entry.id === id));
export const DEFAULT_MODEL = MODEL_CATALOG[0]?.id ?? 'heuristic';
export const modelInfo = id => knownModels.find(model => model.id === id);
export const isModelId = id => Boolean(modelInfo(id));
export const isSelectableModel = id => MODEL_CATALOG.some(model => model.id === id);
export const isRandomSeatModel = id => randomModelIds.includes(id);
export const hasSeatMemory = id => id === 'recurrent_balanced';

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
