import {createHash, randomInt} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {playLiveEpisode, validateSimulationRules} from '../lab/live-game.js';
import {TABLE_SCORING_VERSION} from '../table-scoring.js';
import {hasSplitPolicies, playRequest, runAgent, strategyRequest} from './protocol.js';
import {compactTurn} from './compact-turns.mjs';
import cooperative from './cooperative.js';
import {defaultPolicySeeds, loadMatchModels, startHandModels, validatePolicySeeds} from './load-model.mjs';

export {loadMatchModels};

const uint32 = n => Number.isInteger(n) && n >= 0 && n < 2 ** 32;
export const TRAINING_FORMAT = 'mighty-training-v1';

function sendTrainingRecord(sink, record) {
  const pending = sink(record);
  if (typeof pending?.then === 'function') {
    Promise.resolve(pending).catch(() => {});
    throw new Error('The training record sink must be synchronous.');
  }
}

// S bids carry their action type; the situation already identifies every
// other S or P output. Use the engine-validated action, never a raw proposal.
export function policyOutput(action) {
  if (action.type === 'bid' || action.type === 'pass') return {...action};
  const {type, ...output} = action;
  return structuredClone(output);
}

export function* scheduledDeals(count, firstSeed = 0, firstSeat = 0) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 2 ** 32) {
    throw new Error('대국 수는 1~4294967296 사이의 정수여야 합니다.');
  }
  if (!uint32(firstSeed) || !Number.isInteger(firstSeat) || firstSeat < 0 || firstSeat > 4) {
    throw new Error('첫 배패 시드는 0~4294967295, 첫 좌석은 0~4 사이의 정수여야 합니다.');
  }
  for (let index = 0; index < count; index++) {
    yield {seed:(firstSeed + index) >>> 0, firstSeat:(firstSeat + index) % 5};
  }
}

export function simulateMatch({models, rules, board, seed = board === undefined ? randomInt(2 ** 32) : 0,
  firstSeat = 0, policySeeds = defaultPolicySeeds, maxRedeals = 100, record = false, onTrainingRecord}) {
  if (!Array.isArray(models) || models.length !== 5) throw new Error('다섯 자리에 각각 모델이 필요합니다.');
  if (!uint32(seed)) throw new Error('배패 시드는 0~4294967295 정수여야 합니다.');
  validatePolicySeeds(policySeeds);
  if (!Number.isSafeInteger(maxRedeals) || maxRedeals < 0 || typeof record !== 'boolean') {
    throw new Error('재배분 횟수는 0 이상의 정수, record는 불리언이어야 합니다.');
  }
  const tableRules = validateSimulationRules(rules);
  const agents = startHandModels(Array.from(models), policySeeds);
  if (onTrainingRecord !== undefined) {
    if (typeof onTrainingRecord !== 'function' || !agents.every(hasSplitPolicies)) {
      throw new Error('Training records require five S/P model seats and a synchronous record sink.');
    }
    sendTrainingRecord(onTrainingRecord, {type:'hand', format:TRAINING_FORMAT, seed, firstSeat, rules:{...tableRules},
      scoringVersion:TABLE_SCORING_VERSION, models:agents.map(agent => agent.id),
      ...(board === undefined ? {} : {board:structuredClone({hands:board?.hands, kitty:board?.kitty})})});
  }
  const policies = agents.map((agent, seat) => (view, random) => {
    try {
      const action = runAgent(agent, view, Math.floor(random() * 2 ** 32));
      if (onTrainingRecord) {
        // The model may mutate its private input. Reproject from the unchanged
        // referee view after validation to record exactly what it first saw.
        const input = view.phase === 'play' ? playRequest(view) : strategyRequest(view);
        sendTrainingRecord(onTrainingRecord, {type:'turn', input:compactTurn(input), action:policyOutput(action)});
      }
      return action;
    } catch (cause) {
      throw new Error(`seat ${seat}, ${agent.id}, ${view.phase}: ${cause.message ?? cause}`, {cause});
    }
  });
  const game = playLiveEpisode({seed, firstSeat, board, policies, policySeeds, rules:tableRules, maxRedeals, record});
  if (onTrainingRecord) {
    const {log, ...settled} = game;
    sendTrainingRecord(onTrainingRecord, {type:'result', result:structuredClone(settled)});
  }
  const boardHash = board === undefined ? null :
    createHash('sha256').update(JSON.stringify({hands:board.hands, kitty:board.kitty})).digest('hex');
  return {models:agents.map(agent => agent.id), seed, policySeeds:[...policySeeds], firstSeat, boardHash,
    rules:tableRules, scoringVersion:TABLE_SCORING_VERSION, ...game};
}

// Importing this module only exposes the trusted local runner. A manifest's
// file paths are resolved beside the manifest, independent of the caller's cwd.
export async function* manifestMatches(filename) {
  if (!filename) throw new Error('사용법: npm run ai:match -- agent-kit/fixtures/match.json');
  const config = JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
  const models = await loadMatchModels(config.models, dirname(resolve(filename)));
  if (!Array.isArray(config.games) || config.games.length === 0) throw new Error('games에는 한 판 이상이 필요합니다.');
  const {policySeeds:defaultSeeds = defaultPolicySeeds} = config;
  validatePolicySeeds(defaultSeeds);
  for (const {id, seed, firstSeat, board, policySeeds} of config.games) {
    const gameSeeds = policySeeds ?? defaultSeeds;
    validatePolicySeeds(gameSeeds);
    yield {id, options:{models, rules:config.rules, policySeeds:gameSeeds, record:config.record,
      maxRedeals:config.maxRedeals, seed, firstSeat, board}};
  }
}

async function main(filename) {
  const games = [];
  if (filename === undefined) {
    games.push({id:1, ...simulateMatch({models:Array(5).fill(cooperative)})});
  } else {
    for await (const {id, options} of manifestMatches(filename)) games.push({id, ...simulateMatch(options)});
  }
  console.log(JSON.stringify({games}, null, 2));
}

async function selfPlay(modelFile, count, firstSeed = randomInt(2 ** 32), ...extra) {
  if (!modelFile || !count || extra.length) {
    throw new Error('사용법: npm run ai:match -- --self-play 모델파일 판수 [첫배패시드]');
  }
  const models = await loadMatchModels(Array(5).fill(modelFile));
  let id = 0;
  for (const deal of scheduledDeals(Number(count), Number(firstSeed))) {
    id++;
    try {
      console.log(JSON.stringify({id, ...simulateMatch({models, ...deal})}));
    } catch (cause) {
      throw new Error(`대국 ${id}, seed ${deal.seed}, firstSeat ${deal.firstSeat}: ${cause.message}`, {cause});
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  const run = command === '--self-play' ? selfPlay(...args) : main(command);
  run.catch(error => {console.error(error.message); process.exitCode = 1;});
}
