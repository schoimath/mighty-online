import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {loadMatchModels, simulateMatch} from './match.mjs';
import {defaultPolicySeeds, loadFileModels, startBenchmarkSeat, validatePolicySeeds} from './load-model.mjs';

function summarize(outcomes) {
  const wins = outcomes.reduce((sum, row) => sum + row.win, 0);
  const netChips = outcomes.reduce((sum, row) => sum + row.settlement, 0);
  return {games:outcomes.length, wins, netChips, winRate:wins / outcomes.length, chipsPerGame:netChips / outcomes.length};
}

function modelReport(outcomes) {
  const byRole = {};
  for (const role of ['declarer', 'solo', 'friend', 'opposition']) {
    const group = outcomes.filter(outcome => outcome.role === role);
    if (group.length) byRole[role] = summarize(group);
  }
  return {...summarize(outcomes), byRole};
}

function playVerified(sources, expectedIds, options) {
  function run(seed) {
    const models = sources.map((source, seat) => {
      const model = startBenchmarkSeat(source, options.policySeeds[seat]);
      if (model.id !== expectedIds[seat]) throw new Error('A model factory changed its model ID.');
      return model;
    });
    return simulateMatch({...options, models, seed, record:true});
  }
  const result = run(options.seed);
  // A plain JS object can hide mutable closure state; a file can read the
  // wall clock. Verify every action before publishing a paired chip score.
  if (!isDeepStrictEqual(result.log, run(result.seed).log)) {
    throw new Error('The paired hand could not reproduce its actions. Supply fresh model factories and replayable randomness.');
  }
  return result;
}

// Each pair differs only in who controls the focal seat. All five seats use
// the same underlying board, including when the suite requested a random one.
export function benchmark({candidate, reference, models, games, rules, policySeeds = defaultPolicySeeds, maxRedeals}) {
  if (!Array.isArray(models) || models.length !== 5) throw new Error('배경 모델 다섯 개가 필요합니다.');
  if (!Array.isArray(games) || !games.length) throw new Error('비교할 배패를 하나 이상 지정하세요.');
  validatePolicySeeds(policySeeds);
  const background = Array.from(models, (source, seat) => startBenchmarkSeat(source, policySeeds[seat]).id);
  const candidateId = startBenchmarkSeat(candidate, policySeeds[0]).id;
  const referenceId = startBenchmarkSeat(reference, policySeeds[0]).id;
  const boards = [];
  for (const [index, game] of games.entries()) {
    const gameSeeds = game.policySeeds ?? policySeeds;
    validatePolicySeeds(gameSeeds);
    const pairs = [];
    let seed = game.seed, first;
    for (let seat = 0; seat < 5; seat++) {
      const play = (source, id) => {
        try {
          return playVerified(models.toSpliced(seat, 1, source), background.toSpliced(seat, 1, id),
            {rules, firstSeat:game.firstSeat, seed, policySeeds:gameSeeds, board:game.board, maxRedeals});
        } catch (error) {
          throw new Error(`배패 ${game.id ?? index + 1}, 비교 좌석 ${seat}, 모델 ${id} 대국 실패 · ${error.message}`, {cause:error});
        }
      };
      const base = play(reference, referenceId);
      first ??= base;
      seed = base.seed;
      const challenger = play(candidate, candidateId);
      if (candidate === reference && !isDeepStrictEqual(base.log, challenger.log)) {
        throw new Error('The same model produced different actions in the two arms of a paired hand.');
      }
      const candidateOutcome = challenger.outcomes[seat], referenceOutcome = base.outcomes[seat];
      pairs.push({seat, reference:referenceOutcome, candidate:candidateOutcome,
        chipDifference:candidateOutcome.settlement - referenceOutcome.settlement});
    }
    boards.push({id:game.id ?? index + 1, seed, policySeeds:first.policySeeds, firstSeat:first.firstSeat,
      boardHash:first.boardHash, scoringVersion:first.scoringVersion, rules:first.rules, pairs,
      meanChipDifference:pairs.reduce((sum, p) => sum + p.chipDifference, 0) / 5});
  }
  const pairs = boards.flatMap(board => board.pairs);
  return {candidate:candidateId, reference:referenceId, background,
    boardCount:boards.length, pairedComparisons:pairs.length,
    meanChipDifference:pairs.reduce((sum, p) => sum + p.chipDifference, 0) / pairs.length,
    candidateStats:modelReport(pairs.map(p => p.candidate)), referenceStats:modelReport(pairs.map(p => p.reference)), boards};
}

async function main() {
  const [candidateFile, suiteFile, referenceFile = fileURLToPath(new URL('./cooperative.js', import.meta.url))] = process.argv.slice(2);
  if (!candidateFile || !suiteFile) throw new Error('사용법: node agent-kit/benchmark.mjs 후보파일 대국설정.json [기준모델파일]');
  const suiteText = await readFile(suiteFile);
  const suite = JSON.parse(suiteText.toString('utf8').replace(/^\uFEFF/, ''));
  const dir = dirname(resolve(suiteFile));
  const models = await loadMatchModels(suite.models, dir);
  const [candidate, reference] = await loadFileModels([candidateFile, referenceFile]);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const files = [candidateFile, referenceFile, ...suite.models.map(file => resolve(dir, file))];
  const [candidateHash, referenceHash, ...backgroundHashes] = await Promise.all(files.map(async file => digest(await readFile(file))));
  const report = benchmark({...suite, candidate, reference, models});
  console.log(JSON.stringify({...report, fileHashes:{candidate:candidateHash, reference:referenceHash,
    background:backgroundHashes, suite:digest(suiteText)}}, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
