export const TABLE_SCORING_VERSION = 'contract-reward-13-v3';
export const LEGACY_TABLE_SCORING_VERSION = 'contract-reward-13-v2';

// Rounds dealt before versions were stored used the no-friend bonus.
export function roundScoringVersion(round) {
  return round.scoringVersion ?? LEGACY_TABLE_SCORING_VERSION;
}

export function settlementDetails(result, trump, scoringVersion = TABLE_SCORING_VERSION) {
  const {points, target, won, friend} = result;
  const bonuses = [];
  if (points === 20) bonuses.push('런');
  if (20 - points >= 10) bonuses.push('백런');
  if (trump === 'N') bonuses.push('노기루다');
  if (friend == null && scoringVersion === LEGACY_TABLE_SCORING_VERSION) bonuses.push('노프렌드');
  const difference = points - target;
  const base = won ? 2 * (target - 13) + difference : difference;
  const misdealDoubles = result.misdealDoubles ?? 0;
  if (!Number.isSafeInteger(misdealDoubles) || misdealDoubles < 0) throw new Error('딜미스 횟수를 확인해 주세요.');
  const misdealMultiplier = 2 ** misdealDoubles;
  const multiplier = (2 ** bonuses.length) * misdealMultiplier;
  const unit = base * multiplier;
  if (!Number.isSafeInteger(multiplier) || !Number.isSafeInteger(unit)) throw new Error('정확하게 정산할 수 있는 점수 범위를 넘었습니다.');
  return {base, bonuses, multiplier, misdealDoubles, misdealMultiplier, unit};
}

export function settlements(result, trump, scoringVersion = TABLE_SCORING_VERSION) {
  const {unit} = settlementDetails(result, trump, scoringVersion);
  if (unit === 0) return Array(5).fill(0);
  const deltas = Array.from({length: 5}, (_, seat) => {
    if (seat === result.declarer) return (result.friend == null ? 4 : 2) * unit;
    return seat === result.friend ? unit : -unit;
  });
  if (!deltas.every(Number.isSafeInteger)) throw new Error('정확하게 정산할 수 있는 점수 범위를 넘었습니다.');
  return deltas;
}
