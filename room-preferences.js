import {DEFAULT_TABLE_RULES as DEFAULT_RULES,validateTableRules as validateRules} from './table-deal.js';
import {commonModelChoice, isSelectableModel, modelForNewHand} from './lab/model-catalog.js';
import {normalizeGameSpeed} from './table-timing.js';

const storageKey = 'mighty-room-preferences';

export function roomPreferences() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  let rules = DEFAULT_RULES;
  try { rules = validateRules(saved?.rules); } catch {}
  const roundLimit = saved?.roundLimit;
  const previous = modelForNewHand(saved?.modelChoice ?? commonModelChoice(saved?.models));
  const modelChoice = isSelectableModel(previous) ? previous : 'random';
  return {roundLimit:roundLimit === null || roundLimit === 20 ? roundLimit : 10,
    pace:normalizeGameSpeed(saved?.pace), rules, modelChoice};
}

export function rememberRoom(change) {
  try { localStorage.setItem(storageKey, JSON.stringify({...roomPreferences(), ...change})); } catch {}
}
