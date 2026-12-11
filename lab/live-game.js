import {DEFAULT_TABLE_RULES as DEFAULT_RULES, validateTableRules} from '../table-deal.js';
import {DECK, sortHand} from '../engine.js';
import {applyAction, createGame, eligibleMisdealPoints, getTableBotObservation} from '../table-deal.js';
import {TABLE_SCORING_VERSION, roundScoringVersion, settlements} from '../table-scoring.js';
import {rngFor} from './game.js';

export function validateSimulationRules(rules) {
  if (rules?.scoringVersion !== undefined && rules.scoringVersion !== TABLE_SCORING_VERSION) {
    throw new Error('정산 버전을 확인하세요. 이 시뮬레이터는 ' + TABLE_SCORING_VERSION + '을 사용합니다.');
  }
  return validateTableRules(rules);
}

function fixedOpening(board, firstSeat, rules) {
  if (!Array.isArray(board?.hands) || board.hands.length !== 5 ||
      !Array.from(board.hands).every(hand => Array.isArray(hand) && hand.length === 10) ||
      !Array.isArray(board.kitty) || board.kitty.length !== 3) {
    throw new Error('고정 배패에는 10장씩 다섯 손패와 바닥패 3장이 필요합니다.');
  }
  const cards = [...board.hands.flat(), ...board.kitty];
  if (cards.length !== DECK.length || new Set(cards).size !== DECK.length || !cards.every(card => DECK.includes(card))) {
    throw new Error('고정 배패에는 조커를 포함한 서로 다른 카드 53장이 필요합니다.');
  }
  // Keep the seeded shuffle stream untouched for any later redeal.
  const state = createGame({firstSeat, rules, random:() => 0});
  state.hands = board.hands.map(hand => sortHand([...hand]));
  state.kitty = [...board.kitty];
  return state;
}

export function liveOutcomes(state) {
  if (!state.result) throw new Error('Terminal returns require a finished game.');
  const {won, declarer, friend} = state.result;
  return settlements(state.result, state.bid.suit, roundScoringVersion(state)).map((settlement, seat) => {
    const attacker = seat === declarer || seat === friend;
    const role = seat === declarer ? (friend == null ? 'solo' : 'declarer')
      : seat === friend ? 'friend' : 'opposition';
    return {win: Number(attacker === won), settlement, role, captured: state.captured[seat].length};
  });
}

export function liveUtility(outcome, objective, {scoreScale = 640, alpha = .7} = {}) {
  if (!(Number.isFinite(scoreScale) && scoreScale > 0 && alpha >= 0 && alpha <= 1)) {
    throw new Error('Invalid terminal reward settings.');
  }
  const score = outcome.settlement / scoreScale;
  if (objective === 'win') return outcome.win;
  if (objective === 'score') return score;
  if (objective === 'balanced') return alpha * outcome.win + (1 - alpha) * score;
  throw new Error('Unknown terminal objective: ' + objective);
}

// Keep the large discard × revised-contract mask factored in observe().choices.
// Enumerate its exact Cartesian product only for callers requesting flat actions.
export function legalActionsFromObservation(view) {
  if (view.turn !== view.seat) return [];
  const {choices, hand} = view;
  switch (view.phase) {
    case 'bid': return [{type: 'pass'}, ...choices.bids.map(b => ({type: 'bid', ...b}))];
    case 'friend': return choices.friends.map(call => ({type: 'friend', ...call}));
    case 'play': return choices.plays.map(play => ({type: 'play', ...play}));
    case 'discard': {
      const actions = [];
      for (const contract of choices.contracts) {
        for (let i = 0; i < hand.length - 2; i++) {
          for (let j = i + 1; j < hand.length - 1; j++) {
            for (let k = j + 1; k < hand.length; k++) {
              actions.push({type: 'discard', contract, cards: [hand[i], hand[j], hand[k]]});
            }
          }
        }
      }
      return actions;
    }
    default: return [];
  }
}

export function createLiveEnv({seed, firstSeat = 0, rules = DEFAULT_RULES, maxRedeals = 100, board}) {
  let state, random;
  // G handles the table's opening-hand choice before calling S. Only the
  // current bidder can request a redraw. Only 20 no trump preempts challengers.
  function advanceToPolicyTurn() {
    while (eligibleMisdealPoints(state, state.turn) !== null) {
      applyAction(state, state.turn, {type:'misdeal', dealNo:state.dealNo}, random);
      if (state.dealNo - 1 > maxRedeals) throw new Error('Redeal limit exceeded for deal ' + seed);
    }
  }
  function reset(options = {}) {
    seed = options.seed ?? seed;
    firstSeat = options.firstSeat ?? firstSeat;
    rules = options.rules ?? rules;
    if (Object.hasOwn(options, 'board')) board = options.board;
    random = rngFor(seed);
    state = board === undefined ? createGame({random, firstSeat, rules}) : fixedOpening(board, firstSeat, rules);
    advanceToPolicyTurn();
  }
  reset();
  return {
    reset,
    observe: seat => getTableBotObservation(state, seat),
    legalActions: seat => legalActionsFromObservation(getTableBotObservation(state, seat)),
    step(action) {
      applyAction(state, state.turn, action, random);
      advanceToPolicyTurn();
    },
    terminalReturns: () => liveOutcomes(state),
    get turn() { return state.turn; },
    get done() { return state.result != null; },
    get dealNo() { return state.dealNo; },
    get misdealCount() { return state.misdealCount; },
    get allPassRedeals() { return state.dealNo - 1 - state.misdealCount; },
    get contract() { return state.bid && {...state.bid}; },
    get result() { return state.result && {...state.result}; }
  };
}

export function playLiveEpisode({seed, firstSeat = 0, policies, policySeeds, rules = DEFAULT_RULES,
  maxRedeals = 100, record = false, board}) {
  if (policies?.length !== 5 || !Array.from(policies).every(p => typeof p === 'function')) {
    throw new Error('Provide five episode-local seat policies.');
  }
  const seeds = policySeeds ?? policies.map((_, i) => (seed ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0);
  if (seeds.length !== 5) throw new Error('Five policy seeds required.');
  const random = seeds.map(rngFor);
  const env = createLiveEnv({seed, firstSeat, rules, maxRedeals, board});
  const log = [];
  let actions = 0;
  while (!env.done) {
    if (env.dealNo - 1 > maxRedeals) throw new Error('Redeal limit exceeded for deal ' + seed);
    const seat = env.turn;
    const action = policies[seat](env.observe(seat), random[seat]);
    if (record) log.push({seat, action: structuredClone(action)});
    env.step(action);
    actions++;
  }
  const result = env.result;
  return {outcomes: env.terminalReturns(), contract: env.contract, actions, attackWon: result.won,
    attackPoints: result.points, redealCount: env.allPassRedeals, misdealCount: env.misdealCount,
    ...(record ? {log} : {})};
}
