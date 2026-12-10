import {applyAction as applyEngineAction, botObservation, createGame as deal, getView as project, pointsIn} from './engine.js';
import {canDeclareSetting, finishSettingFriendTrick} from './table-setting.js';
import {roundScoringVersion, TABLE_SCORING_VERSION} from './table-scoring.js';
import {withJokerStatus} from './table-joker.js';

export {canDeclareSetting, resolveSetting} from './table-setting.js';

import {DEFAULT_RULES as ENGINE_RULES, validateRules as engineRules} from './engine.js';
export const DEFAULT_TABLE_RULES=Object.freeze({...ENGINE_RULES,doubleMisdeal:true});
export function validateTableRules(rules={},defaults=DEFAULT_TABLE_RULES) {
  const basic=engineRules(rules,defaults);
  const doubleMisdeal=rules.doubleMisdeal === undefined ? defaults.doubleMisdeal ?? true : rules.doubleMisdeal;
  if(typeof doubleMisdeal !== 'boolean') throw new Error('딜미스 배수의 적용 여부를 선택해 주세요.');
  return {...basic,doubleMisdeal};
}

// Bound rejection sampling if the supplied source cannot complete an unbiased shuffle.
function dealRandom(random) {
  let draws = 0;
  const sample = new Uint32Array(1);
  return () => {
    if (++draws > 4096) throw new Error('카드를 섞지 못했습니다. 다시 시도해 주세요.');
    const value = random ? random() : crypto.getRandomValues(sample)[0] / 2 ** 32;
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('카드 배분 난수가 올바르지 않습니다.');
    return value;
  };
}

export function misdealPoints(hand) {
  // During bidding the spade ace counts as zero and the Joker as minus one.
  return pointsIn(hand) - Number(hand.includes('SA')) - Number(hand.includes('JK'));
}

function isMaximumBid(bid) {
  return bid?.points === 20 && bid.suit === 'N';
}

export function eligibleMisdealPoints(state, seat) {
  if (state.phase !== 'bid' || isMaximumBid(state.bid) || seat !== state.turn ||
      state.bidHistory.some(entry => entry.seat === seat)) return null;
  const points = misdealPoints(state.hands[seat]);
  return points <= 0 ? points : null;
}

export function createGame(options = {}) {
  const random = dealRandom(options.random);
  const rules=validateTableRules(options.rules);
  return Object.assign(deal({...options,rules,random}), {rules,misdealCount:0, scoringVersion:TABLE_SCORING_VERSION});
}

// Archived auctions can end on a suited 20. Preserve the actual passes while
// using the normal bid validation, contract award and kitty transfer.
export function awardFinalTwenty(state, seat, action) {
  if (state.phase !== 'bid' || action?.type !== 'bid' || action.points !== 20) {
    throw new Error('입찰 중인 20점 공약만 확정할 수 있습니다.');
  }
  const closing = {...state, passed:state.passed.map((_, index) => index !== seat)};
  applyEngineAction(closing, seat, action);
  return Object.assign(state, closing, {passed:state.passed});
}

function applySingleAction(state, seat, action, randomSource) {
  if (action?.type === 'misdeal') {
    const points = eligibleMisdealPoints(state, seat);
    if (points === null || action.dealNo !== state.dealNo || 'redeal' in action) {
      throw new Error('현재 손패에서는 딜미스를 선택할 수 없습니다.');
    }
    const lastMisdeal = {dealNo:state.dealNo, seat, hand:[...state.hands[seat]], points};
    const next = deal({firstSeat:seat, rules:state.rules ?? project(state,seat).rules, random:dealRandom(randomSource)});
    next.rules.doubleMisdeal = state.rules?.doubleMisdeal === true;
    // The engine returns the packets in shuffle order. Deliver the first
    // packet to the player who called the misdeal, then continue clockwise.
    const packets = next.hands;
    next.hands = packets.map((_, receivingSeat) => packets.at(receivingSeat - seat));
    return Object.assign(state, next, {dealNo:state.dealNo + 1, misdealCount:(state.misdealCount ?? 0) + 1,
      scoringVersion:roundScoringVersion(state), redealReason:'misdeal', lastMisdeal});
  }
  if (state.settingAwaitingFriend && state.trick.length === 4) {
    return finishSettingFriendTrick(state, seat, action);
  }
  if (state.phase === 'bid' && action?.type === 'bid' && isMaximumBid(action)) {
    return awardFinalTwenty(state, seat, action);
  }
  if (state.phase !== 'bid' || state.bid || action?.type !== 'pass') {
    return applyEngineAction(state, seat, action);
  }
  // Validate the replacement before committing the fifth pass, so a failed
  // shuffle leaves the host's round and revision available for a retry.
  const next = {...state, passed: [...state.passed], bidHistory: [...state.bidHistory]};
  const random = dealRandom(randomSource);
  applyEngineAction(next, seat, action, random);
  if (next.dealNo !== state.dealNo) {
    next.rules.doubleMisdeal = state.rules?.doubleMisdeal === true;
    next.redealReason = 'allPass';
    next.lastMisdeal = null;
    next.scoringVersion = roundScoringVersion(state);
  }
  return Object.assign(state, next);
}

export function applyAction(state, seat, action, randomSource, history) {
  if (action?.type === 'prepare') {
    if (state.phase !== 'discard') throw new Error('지금은 카드를 묻을 차례가 아닙니다.');
    // Both choices and both recurrent observations commit together. The second
    // choice must be validated against the revised contract and the ten-card hand.
    const next = structuredClone(state);
    const entries = history && [];
    applyAction(next, seat, {type:'discard', cards:action.cards, contract:action.contract}, randomSource, entries);
    applyAction(next, seat, {type:'friend', kind:action.friend?.kind, card:action.friend?.card}, randomSource, entries);
    if (history) history.push(...entries);
    return Object.assign(state, next);
  }
  const observation = history && action?.type !== 'misdeal' && getTableBotObservation(state, seat);
  const result = applySingleAction(state, seat, action, randomSource);
  if(state.result && state.rules?.doubleMisdeal === true && state.misdealCount > 0) state.result.misdealDoubles=state.misdealCount;
  if (observation && state.dealNo === observation.dealNo) {
    const entry = {observation};
    if (observation.phase === 'discard') entry.action = {contract:{...state.bid}};
    history.push(entry);
  }
  return result;
}

export function getTableBotObservation(state, seat) {
  const view=withJokerStatus(botObservation(state,seat));
  return withPrivateMisdeal(state, {...view,rules:{...view.rules,doubleMisdeal:state.rules?.doubleMisdeal === true},
    misdealCount:state.misdealCount ?? 0,scoringVersion:roundScoringVersion(state)});
}

function withPrivateMisdeal(state, view) {
  const points = eligibleMisdealPoints(state, view.seat);
  if (points !== null) {
    view.choices.misdeal = true;
    view.misdealPoints = points;
  }
  return view;
}

export function getView(state, seat, settingAvailable = false) {
  const view = project(state, seat);
  if (view.choices.discard) {
    // The presence of this private choice list advertises the atomic command
    // to new clients. Legacy clients continue to submit the two choices separately.
    view.choices.discardFriends = project({...state, phase:'friend'}, seat).choices.friends;
  }
  return withTableRules(state, withPrivateMisdeal(state, view), settingAvailable);
}

export function getSpectatorView(state) {
  // Reuse the table's public masking of captured piles, the friend and the
  // most recent trick. New fields on player projections stay private until
  // explicitly included here. An inactive seat has no possible moves.
  const inactive = state.turn === 0 ? 1 : 0;
  const {phase, turn, dealNo, rules, counts, passed, bid, bidHistory, declarer, friendKnown, friend,
    call, trick, trickNo, lastTrick, result, scores, captured, choices} = project(state, inactive);
  return withTableRules(state, {seat:-1, selfRole:'spectator', hand:[], discarded:[], choices,
    phase, turn, dealNo, rules, counts, passed, bid, bidHistory, declarer, friendKnown, friend,
    call, trick, trickNo, lastTrick, result, scores, captured});
}

// The replacement deck already exists on the authority. Only the declared
// (discarded) hand is visible while the table is showing it.
export function concealNextDeal(view) {
  const {misdealPoints, ...publicDeal} = view;
  return {...publicDeal, hand:[], turn:null, misdealRevealPending:true,
    choices:{canPass:false,bids:[],discard:false,contracts:[],friends:[],plays:[]}};
}

function withTableRules(state, view, settingAvailable = false) {
  if (state.phase === 'play' || state.result?.setting) {
    view.choices.canDeclareSetting = settingAvailable === true && canDeclareSetting(state, view.seat);
    if (view.choices.canDeclareSetting) view.choices.settingGuaranteed = true;
    view.settingAwaitingFriend = Boolean(state.settingAwaitingFriend);
  }
  if (state.phase === 'result' && state.result?.setting?.success === true && state.settingHands) {
    view.settingHands = state.settingHands.map(hand => [...hand]);
  }
  if (state.result?.setting?.success === false) {
    view.settingPenaltyCards = state.settingOppositionPile.slice();
  }
  if (state.redealReason) view.redealReason = state.redealReason;
  if (state.lastMisdeal && state.phase === 'bid' && !state.bidHistory.length) {
    view.lastMisdeal = structuredClone(state.lastMisdeal);
  }
  return {...view, rules:{...view.rules,doubleMisdeal:state.rules?.doubleMisdeal === true}, misdealCount: state.misdealCount ?? 0, scoringVersion: roundScoringVersion(state)};
}
