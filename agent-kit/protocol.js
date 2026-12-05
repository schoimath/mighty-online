import {withJokerStatus} from '../table-joker.js';
import {roundScoringVersion} from '../table-scoring.js';
import {winningPlay} from '../engine.js';

export const API_VERSION = 1;
export const SPLIT_API_VERSION = 2;

const contract = ({suit,points}) => ({suit,points});
const bidRecord = ({seat, pass, suit, points}) => pass ? {seat, pass:true} : {seat, suit, points};
function publicRules({minBid,allowFirstFriend,allowFirstJokerCall,allowLastJoker,doubleMisdeal}) {
  return {minBid,allowFirstFriend,allowFirstJokerCall,allowLastJoker,doubleMisdeal:doubleMisdeal === true};
}

function modelRules(view) {
  return {...publicRules(view.rules), scoringVersion:roundScoringVersion(view)};
}

function auctionState(view, bidHistory) {
  return {
    firstSeat:bidHistory[0]?.seat ?? view.turn,
    auctionContract:view.declarer == null ? null : bidHistory.findLast(entry => !entry.pass) ?? null,
    finalContract:['friend','play','result'].includes(view.phase) && view.bid ? bidRecord(view.bid) : null,
  };
}

const call = value => value.kind === 'card' ? {kind:'card',card:value.card} : {kind:value.kind};
function play(value) {
  const move = {card:value.card};
  if (value.suit !== undefined) move.suit = value.suit;
  if (value.jokerCall === true) move.jokerCall = true;
  return move;
}
const played = value => ({seat:value.seat, ...play(value)});
const trickRecord = trick => ({number:trick.number, winner:trick.winner, points:trick.points,
  cards:trick.cards.map(played), ...(trick.finalPlay ? {finalPlay:played(trick.finalPlay)} : {})});

export function friendReveal(view) {
  if (!view.friendKnown || !view.call) return null;
  if (view.call.kind === 'none') return {kind:'none'};
  const completed = view.playedTricks ?? [];
  if (view.call.kind === 'first') {
    const first = completed.find((trick, index) => (trick.number ?? index + 1) === 1) ??
      (view.lastTrick?.number === 1 ? view.lastTrick : null);
    if (first) return {kind:'first', trickNo:1, winner:first.winner ?? view.friend ?? view.declarer};
  } else {
    for (const [index, trick] of [...completed, {number:view.trickNo, cards:view.trick}].entries()) {
      const playIndex = trick.cards.findIndex(move => move.card === view.call.card);
      if (playIndex >= 0) return {kind:'card', trickNo:trick.number ?? index + 1, playIndex, playedBy:trick.cards[playIndex].seat};
    }
  }
  return view.phase === 'result' ? {kind:'result'} : null;
}

export function turnRequest(view, seed, version = API_VERSION) {
  if (version !== API_VERSION && version !== SPLIT_API_VERSION) throw new Error('지원하지 않는 AI API 버전입니다.');
  const v = withJokerStatus(view);
  const self = v.seat === v.declarer;
  // Explicitly project game information. Account and transport metadata stay outside the API.
  const observation = {
    seat:v.seat, turn:v.turn, phase:v.phase, dealNo:v.dealNo, rules:v.rules,
    ...(v.misdealCount > 0 ? {misdealCount:v.misdealCount} : {}),
    hand:v.hand, counts:v.counts, passed:v.passed, bid:v.bid,
    bidHistory:v.bidHistory.map(bidRecord),
    declarer:v.declarer, friendKnown:v.friendKnown, friend:v.friendKnown ? v.friend : null,
    call:v.call, selfRole:v.selfRole, trick:v.trick, trickNo:v.trickNo, lastTrick:v.lastTrick,
    playedTricks:v.playedTricks ?? [], jokerPlayed:v.jokerPlayed, scores:v.scores, captured:v.captured,
    knownKitty:self ? v.knownKitty ?? [] : [], discarded:self ? v.discarded : [], choices:v.choices,
  };
  if (version === SPLIT_API_VERSION) {
    // Allow-list nested data as well. A UI-only choice (e.g. a verified claim)
    // can depend on other hands and must never become a model feature.
    observation.rules = publicRules(v.rules);
    observation.bid = v.bid && {seat:v.bid.seat, ...contract(v.bid)};
    observation.call = v.call && call(v.call);
    observation.trick = v.trick.map(played);
    observation.lastTrick = v.lastTrick && trickRecord(v.lastTrick);
    observation.playedTricks = observation.playedTricks.map(trickRecord);
    const choices = v.choices;
    observation.choices = {canPass:choices.canPass, bids:choices.bids.map(contract), discard:choices.discard,
      contracts:choices.contracts.map(contract), friends:choices.friends.map(call), plays:choices.plays.map(play)};
    // The first recorded bid or pass is still available after a contract revision.
    // On the opening decision, the actor is the first bidder.
    Object.assign(observation, auctionState(v, observation.bidHistory));
    observation.scoringVersion = roundScoringVersion(v);
    observation.friendReveal = friendReveal(v);
  }
  return {apiVersion:version, seed, observation:structuredClone(observation)};
}

// Inputs for S are independent of inference RNG and transport metadata.
// Copy the original legal choices so a model cannot modify its own validator.
export function strategyRequest(view) {
  const situation = view.phase;
  let choices;
  switch (situation) {
    case 'bid': choices = {canPass:view.choices.canPass, bids:view.choices.bids.map(contract)}; break;
    case 'discard': choices = {contracts:view.choices.contracts.map(contract)}; break;
    case 'friend': choices = {friends:view.choices.friends.map(call)}; break;
    default: throw new Error('selectContractAction은 입찰, 묻기, 프렌드 지정 단계에서 호출합니다.');
  }
  const bidHistory = view.bidHistory.map(bidRecord);
  const declarer = view.seat === view.declarer && situation !== 'bid';
  const observations = {
    seat:view.seat, dealNo:view.dealNo, hand:view.hand, counts:view.counts, passed:view.passed,
    ...(view.misdealCount > 0 ? {misdealCount:view.misdealCount} : {}),
    bid:view.bid && bidRecord(view.bid), bidHistory, declarer:view.declarer,
    ...auctionState(view, bidHistory),
    knownKitty:declarer ? view.knownKitty ?? [] : [],
    discarded:declarer && situation === 'friend' ? view.discarded ?? [] : [],
    choices,
  };
  return {R:modelRules(view), observations:structuredClone(observations), situation};
}

// Rebuild public events from their visible fields. The engine's live view,
// private role inference, scoring piles and settlement hints stay with G.
export function playRequest(view) {
  if (view.phase !== 'play') throw new Error('pickCardToPlay는 카드를 내는 단계에서 호출합니다.');
  const v = withJokerStatus(view);
  const isDeclarer = v.seat === v.declarer;
  const observations = {
    seat:v.seat, hand:[...v.hand],
    ...(v.misdealCount > 0 ? {misdealCount:v.misdealCount} : {}),
    knownKitty:isDeclarer ? [...(v.knownKitty ?? [])] : [],
    discarded:isDeclarer ? [...(v.discarded ?? [])] : [],
    bidHistory:v.bidHistory.map(bidRecord), contract:{seat:v.declarer, ...contract(v.bid)},
    call:call(v.call), friendReveal:friendReveal(v),
    playedTricks:(v.playedTricks ?? []).map((trick, index) => ({
      // A cards-only history still determines the winner under this hand's rules.
      winner:trick.winner ?? winningPlay({bid:v.bid, rules:v.rules, trickNo:trick.number ?? index + 1}, trick.cards).seat,
      cards:trick.cards.map(played),
    })),
    trick:v.trick.map(played), choices:{plays:v.choices.plays.map(play)},
  };
  return {R:modelRules(v), observations};
}

const sameContract = (a, b) => a.suit === b.suit && a.points === b.points;

export function legalAction(view, action) {
  const {phase, choices} = view;
  if (view.seat !== view.turn || !action || typeof action !== 'object') return null;
  if (phase === 'bid' && action.type === 'pass' && choices.canPass) return {type:'pass'};
  if (phase === 'bid' && action.type === 'bid') {
    const bid = choices.bids.find(move => sameContract(move, action));
    if (bid) return {type:'bid', ...bid};
  }
  if (phase === 'friend' && action.type === 'friend') {
    const call = choices.friends.find(move => move.kind === action.kind && move.card === action.card);
    if (call) return {type:'friend', ...call};
  }
  if (phase === 'play' && action.type === 'play') {
    const play = choices.plays.find(move => move.card === action.card && move.suit === action.suit &&
      (move.jokerCall ?? false) === (action.jokerCall ?? false));
    if (play) return {type:'play', ...play};
  }
  if (phase === 'discard' && action.type === 'discard' && choices.discard) {
    const {cards, contract = view.bid} = action;
    const bid = contract && choices.contracts.find(move => sameContract(move, contract));
    if (bid && Array.isArray(cards) && cards.length === 3 && new Set(cards).size === 3 &&
        Array.from(cards).every(card => view.hand.includes(card))) {
      return {type:'discard', cards:[...cards], ...(action.contract === undefined ? {} : {contract:{...bid}})};
    }
  }
  return null;
}

// Discarding and calling a friend each have one action type in their phase.
// Keep the engine's explicit tags internal, while accepting a matching tag.
export function strategyAction(view, proposal) {
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) return null;
  if (view.phase === 'bid') return legalAction(view, proposal);
  if (view.phase !== 'discard' && view.phase !== 'friend') return null;
  if (Object.hasOwn(proposal,'type') && proposal.type !== view.phase) return null;
  if (view.phase === 'friend' && Object.keys(proposal).some(key => !['kind','card','type'].includes(key))) return null;
  return legalAction(view, {...proposal, type:view.phase});
}

export function playAction(view, proposal) {
  if (view.phase !== 'play' || view.seat !== view.turn || !proposal || typeof proposal !== 'object' ||
      Array.isArray(proposal) || Object.keys(proposal).some(key => !['card','suit','jokerCall'].includes(key))) return null;
  const {jokerCall = false} = proposal;
  const move = withJokerStatus(view).choices.plays.find(move => move.card === proposal.card &&
    move.suit === proposal.suit && (move.jokerCall ?? false) === jokerCall);
  return move ? {type:'play', ...play(move)} : null;
}

export function hasSplitPolicies(agent) {
  return typeof agent?.selectContractAction === 'function' && typeof agent.pickCardToPlay === 'function';
}

const usesLegacyDecide = agent => agent?.apiVersion === API_VERSION && typeof agent.decide === 'function';
const missingPolicy = 'AI에 selectContractAction과 pickCardToPlay 함수가 모두 필요합니다.';

export function checkAgent(agent) {
  if (!hasSplitPolicies(agent) && !usesLegacyDecide(agent)) throw new Error(missingPolicy);
  if (typeof agent.id !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(agent.id) ||
      agent.id === 'random' || typeof agent.label !== 'string' ||
      !agent.label.trim() || typeof agent.description !== 'string') {
    throw new Error('AI의 id, label, description을 확인하세요.');
  }
  return agent;
}

export function invokePolicy(agent, request) {
  if (request.apiVersion === API_VERSION) return agent.decide(request);
  const {R, observations, situation} = request;
  return situation === undefined ? agent.pickCardToPlay(R, observations) :
    agent.selectContractAction(R, observations, situation);
}

export function runAgent(agent, view, seed, beforeDecision) {
  const visible = withJokerStatus(view);
  let request, validate;
  if (!hasSplitPolicies(agent)) {
    if (!usesLegacyDecide(agent)) throw new Error(missingPolicy);
    request = turnRequest(visible, seed);
    validate = legalAction;
  } else if (visible.phase === 'play') {
    request = playRequest(visible);
    validate = playAction;
  } else {
    request = strategyRequest(visible);
    validate = strategyAction;
  }
  beforeDecision?.(request);
  const proposal = invokePolicy(agent, request);
  if (typeof proposal?.then === 'function') {
    Promise.resolve(proposal).catch(() => {});
    throw new Error('AI는 이번 수를 동기적으로 반환해야 합니다.');
  }
  const action = validate(visible, proposal);
  if (!action) throw new Error(`${agent.id} 모델이 ${view.phase} 단계에서 유효한 수를 반환하지 않았습니다.`);
  return action;
}
