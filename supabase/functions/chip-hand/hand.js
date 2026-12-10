import {validateTableRules as validateRules} from '../../../table-deal.js';
import {reservedNickname,reservedNameMessage} from '../../../nickname.js';
import {applyAction, canDeclareSetting, concealNextDeal, createGame, getSpectatorView, getTableBotObservation, getView, resolveSetting} from '../../../table-deal.js';
import {analyzeSetting, settingPosition} from '../../../table-claim.js';
import {roundScoringVersion, settlements} from '../../../table-scoring.js';
import {handSeries} from '../../../table-series.js';
import {jokerWasPlayed, withJokerStatus} from '../../../table-joker.js';
import {createTableRunner, hasSeatMemory, isExternalModel, isModelId, memoryForReplacement} from '../../../lab/table-agents.js';
import {botTurnDelay, HUMAN_TURN_MS, MISDEAL_REVEAL_MS, normalizeGameSpeed, paceMultiplier, THINKING_TIME_MS} from '../../../table-timing.js';
import {beginGameRecord, checkGameRecordPosition, recordAcceptedMove, recordSubstitution} from './game-record.js';

const RECONNECT_MS = 120_000;
const CATCHUP_BUDGET_MS = 120;
const MAX_UNATTENDED_MOVES = 64;
const SUBSTITUTE_NAMES = ['AI 솔', 'AI 달', 'AI 별', 'AI 구름', 'AI 바다'];
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const five = value => Array.isArray(value) && value.length === 5;
const check = (condition, message, status = 400) => {
  if (!condition) throw Object.assign(new Error(message), {status});
};

function manifestOf(request) {
  const {host, room, seats, names, models, firstSeat} = request;
  check(uuid(host) && typeof room === 'string' && /^[A-Z0-9]{6}$/.test(room), '방 정보가 올바르지 않습니다.');
  check(five(seats) && seats.every(id => id === null || uuid(id)), '참가자 계정을 확인해 주세요.');
  const normalized = seats.map(id => id && id.toLowerCase());
  const humans = normalized.filter(Boolean);
  check(humans.length && new Set(humans).size === humans.length, '서로 다른 계정으로 자리에 참가해 주세요.');
  check(five(names) && names.every(n => typeof n === 'string' && n.trim() && n.length <= 16), '자리별 닉네임을 확인해 주세요.');
  check(!names.some((name,seat) => normalized[seat] && reservedNickname(name)),reservedNameMessage);
  check(five(models) && models.every(isModelId), '자리별 AI 모델을 확인해 주세요.');
  check(Number.isInteger(firstSeat) && firstSeat >= 0 && firstSeat < 5, '첫 공약 자리를 확인해 주세요.');
  const pace = normalizeGameSpeed(request.pace);
  check(request.pace === undefined || pace === request.pace, '테이블 진행 속도를 확인해 주세요.');
  check(request.autoPlay === undefined || typeof request.autoPlay === 'boolean', '10초 자동진행 설정을 확인해 주세요.');
  const series = handSeries(request.series?.roundNumber, request.series?.roundLimit);
  check(request.series === undefined || series, '경기 판수를 확인해 주세요.');
  check(request.rankedAI === undefined || request.rankedAI === 1, 'AI 선수 참가 방식을 확인해 주세요.');
  check(request.seriesRoster === undefined || (request.seriesRoster === 1 && request.rankedAI === 1 && series),
    '경기별 AI 배정 정보를 확인해 주세요.');
  const rules = validateRules(request.rules);
  // Old clients never saw this option. Preserve their consent digest and their
  // original stake. Current table clients always send the explicit boolean.
  if (request.rules?.doubleMisdeal === undefined) delete rules.doubleMisdeal;
  // Keep default settings out of the hash so existing signed-off tables can start.
  return {host:host.toLowerCase(), room, seats:normalized, names:names.map(n => n.trim()),
    models, rules, firstSeat, ...(pace === 'normal' ? {} : {pace}),
    ...(request.autoPlay === false ? {autoPlay:false} : {}), ...(series ? {series} : {}),
    ...(request.rankedAI === 1 ? {rankedAI:1} : {}), ...(request.seriesRoster === 1 ? {seriesRoster:1} : {})};
}

async function hashManifest(spec) {
  const bytes = new TextEncoder().encode(JSON.stringify(spec));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('');
}

export function chipManifestDigest(input) {
  return hashManifest(manifestOf(input));
}

// The database serializes deal creation and validates every signed consent,
// including idempotent retries after a lost response.
async function startHand(db, hand, spec, hash, now) {
  const row = await db.start(hand, spec, createState(spec, hash, now));
  check(row.host === spec.host && row.state.manifest === hash, '이미 다른 조건으로 시작된 판입니다.', 409);
  return restoreFixedClock(row, db.save, now);
}

export async function startPublicLobbyHand(input, db, now = Date.now()) {
  check(uuid(input.handId), '판 번호가 올바르지 않습니다.');
  const spec = manifestOf(input);
  const row = await startHand(db, input.handId.toLowerCase(), spec, await hashManifest(spec), now);
  return publicHandReceipt(row, now);
}

function turnDeadline(state) {
  return state.round.result || state.bots[state.round.turn] ? null : state.turnDeadline ?? null;
}

function revealUntil(state) {
  return state.round.lastMisdeal?.until ?? 0;
}

// A lone participant can disconnect with nobody left to report it. The
// connection lease is independent of the time allowed for their decision.
function updateSoloPresence(state, now) {
  state.soloPresenceUntil = state.bots.filter(bot => !bot).length === 1 ? now + RECONNECT_MS : null;
  if (turnDeadline(state) !== null) state.dueAt = Math.min(state.turnDeadline, state.soloPresenceUntil ?? Infinity);
}

function scheduleTurn(state, now, botTime = now, previousSeat) {
  const g = state.round;
  // The deadline includes ten seconds of overtime. Save only the reserve
  // still unused by the previous actor; reads never consume or extend it.
  const banks = state.thinkingTime;
  if (banks && Number.isFinite(state.turnDeadline)) {
    const remaining = state.turnDeadline - HUMAN_TURN_MS - now;
    const seat = previousSeat ?? g.turn;
    banks[seat] = Math.max(0, Math.min(banks[seat], remaining));
  }
  const hold = revealUntil(state);
  state.turnDeadline = !g.result && !state.bots[g.turn] ? Math.max(now, hold) + banks[g.turn] + HUMAN_TURN_MS : null;
  if (g.result) state.dueAt = null;
  else if (!state.bots[g.turn]) state.dueAt = Math.min(state.turnDeadline, state.soloPresenceUntil ?? Infinity);
  else state.dueAt = Math.max(botTime, hold) + botTurnDelay(g, state.pace, {showRedeal:false});
}

function createState(spec, manifest, now) {
  const state = {manifest, names:spec.names, models:spec.models, firstSeat:spec.firstSeat, pace:normalizeGameSpeed(spec.pace), autoPlay:true,
    ...(spec.rankedAI === 1 ? {rankedAI:1} : {}),
    ...(spec.seriesRoster === 1 ? {seriesRoster:1} : {}),
    ...(spec.series ? {series:spec.series} : {}),
    round:createGame({firstSeat:spec.firstSeat,rules:{...spec.rules,doubleMisdeal:spec.rules.doubleMisdeal === true}}), bots:spec.seats.map(id => id === null),
    thinkingTime:spec.seats.map(id => id ? THINKING_TIME_MS : 0),
    history:Array.from({length:5}, () => []), memory:Array(5).fill(null), dueAt:null};
  state.gameRecord = beginGameRecord(state.round, state.bots, state.models);
  updateSoloPresence(state, now);
  scheduleTurn(state, now);
  return state;
}

// Only the DB assignment belongs to a ranked player. A substitute AI still
// plays on the original member's account and must not impersonate a profile.
function rankedAt(row, seat) {
  const p = row.rankedBots?.[seat];
  return row.state.rankedAI === 1 && row.seats[seat] === null && row.state.bots[seat] && p &&
    p.model === row.state.models[seat] && typeof p.nickname === 'string' && p.nickname.trim() && p.nickname.length <= 16
    ? {nickname:p.nickname, model:p.model} : null;
}

function nameAt(row, seat) {
  const profile = rankedAt(row, seat);
  if (profile) return 'AI ' + profile.nickname;
  return row.seats[seat] && row.state.bots[seat] && !row.state.round.result
    ? SUBSTITUTE_NAMES[seat] : row.state.names[seat];
}

// Polls and revision-preserving clock changes can read the same deal many
// times. Include every solver input, so a cached line cannot cross positions.
const settingProofs = new Map();
function settingProof(round, seat) {
  if (!canDeclareSetting(round, seat)) return null;
  const position = settingPosition(round);
  const key = JSON.stringify(position);
  if (!settingProofs.has(key)) {
    if (settingProofs.size >= 64) settingProofs.delete(settingProofs.keys().next().value);
    settingProofs.set(key, analyzeSetting(position));
  }
  return settingProofs.get(key);
}

function present(row, id, now) {
  const {state} = row, round = state.round;
  const owner = id ? row.seats.indexOf(id) : -1;
  const seat = owner >= 0 && !state.bots[owner] ? owner : -1;
  const seenJoker = jokerWasPlayed(round);
  const hold = revealUntil(state), revealing = now < hold;
  function project(view) {
    if (revealing) return concealNextDeal(view);
    delete view.lastMisdeal;
    return withJokerStatus(view, seenJoker);
  }
  const publicGame = (id === row.host || seat < 0) ? project(getSpectatorView(round)) : null;
  const game = seat >= 0 ? project(getView(round, seat, settingProof(round, seat)?.success)) : publicGame;
  if (game.phase === 'discard' && seat === game.declarer) game.incomingCards = [...round.knownKitty];
  const deltas = round.result ? settlements(round.result, round.bid.suit, roundScoringVersion(round)) : null;
  // Game points stay intact even when the official chip transfer is capped.
  // Hands already open at rollout use their original one-chip-per-point rule.
  const chipDeltas = row.settled && deltas ? state.chipDeltas ?? deltas : null;
  const deadline = revealing ? null : turnDeadline(state);
  const thinkingDeadline = deadline !== null && state.thinkingTime?.[round.turn] > 0 ? deadline - HUMAN_TURN_MS : null;
  const showBanks = !round.result && state.thinkingTime;
  const seatTimeBanks = state.bots.map((bot, i) => {
    if (bot || !showBanks) return null;
    const left = state.thinkingTime[i];
    return i === round.turn && deadline !== null ? Math.max(0, Math.min(left, deadline - HUMAN_TURN_MS - now)) : left;
  });
  const rankedBots = row.seats.map((_, i) => rankedAt(row, i));
  const seatBalances = row.seats.map((account, i) =>
    (rankedBots[i] || (account && (!state.bots[i] || row.settled))) && Number.isSafeInteger(row.seatBalances?.[i]) ? row.seatBalances[i] : null);
  return {handId:row.hand, room:row.room, revision:row.revision, seat, game, bots:state.bots,
    ...(rankedBots.some(Boolean) ? {rankedBots} : {}),
    ...(state.seriesRoster === 1 ? {seriesRoster:1} : {}),
    ...(state.series ? {series:state.series} : {}),
    names:state.names.map((_, i) => nameAt(row, i)), seatBalances, models:state.models, firstSeat:round.firstSeat ?? state.firstSeat, pace:normalizeGameSpeed(state.pace),
    autoPlay:true, dueAt:revealing ? hold : deadline ?? state.dueAt, turnDeadline:deadline, serverNow:now, lastTimedAction:state.lastTimedAction ?? null,
    thinkingDeadline, seatTimeBanks, timeBankMs:state.thinkingTime ? THINKING_TIME_MS : 0,
    deltas, ...(owner >= 0 && deltas ? {myDelta:deltas[owner], mySettlementSeat:owner} : {}),
    ...(chipDeltas ? {chipDeltas, ...(owner >= 0 ? {myChipDelta:chipDeltas[owner]} : {})} : {}),
    ...(id === row.host ? {publicGame} : {})};
}

export function publicHandReceipt(row, now = Date.now()) {
  const receipt = present(row, null, now);
  return {...receipt, publicGame:receipt.game};
}

function replaceSeat(state, seat, reason) {
  checkGameRecordPosition(state);
  if (hasSeatMemory(state.models[seat])) {
    state.memory[seat] = memoryForReplacement(state.models[seat], state.history[seat]);
    state.history[seat] = [];
  }
  state.bots[seat] = true;
  recordSubstitution(state,seat,reason);
}

function move(row, action, now, memory = null, botTime = now, source = 'human') {
  const s = row.state, r = s.round, seat = r.turn, before = r.dealNo;
  checkGameRecordPosition(s);
  const name = nameAt(row, seat);
  const track = !s.bots[seat] && hasSeatMemory(s.models[seat]);
  if (action?.type === 'claim') {
    const proof = settingProof(r, seat);
    check(proof?.success, '남은 트릭을 모두 딸 수 있다고 확인된 경우에만 세팅할 수 있습니다.', 409);
    resolveSetting(r, seat, proof);
  } else {
    applyAction(r, seat, action, undefined, track ? s.history[seat] : undefined);
    if (action.type === 'misdeal') Object.assign(r.lastMisdeal, {name, until:now + MISDEAL_REVEAL_MS});
    if (!track && memory !== null) s.memory[seat] = memory;
    if (r.dealNo !== before) {
      // A shuffle during the auction stays inside this hand. External S/P seats
      // retain the same lifetime as G; the native GRU restarts at the deal.
      s.memory = s.memory.map((value, index) => isExternalModel(s.models[index]) ? value : null);
      s.history = Array.from({length:5}, () => []);
    }
    if (action.type === 'bid' || action.type === 'pass') {
      const entry = r.bidHistory.at(-1);
      if (entry) entry.name = name;
    }
  }
  recordAcceptedMove(s, before, seat, action.type, source);
  scheduleTurn(s, now, botTime, seat);
  if (r.result) { s.memory.fill(null); s.history = []; }
}

function advanceDue(row, now, catchup) {
  const s = row.state;
  const allBots = s.bots.every(Boolean);
  const finishing = s.finishUnattended === true && allBots;
  let due = s.dueAt;
  if (s.round.result || due > now || now < revealUntil(s)) return false;
  // The clock only replays elapsed turns. An account explicitly closing an
  // all-AI hand also waives the pauses between moves. Persist a bounded batch
  // so expensive bot decisions or repeated redeals can resume on another call.
  const limit = finishing || (catchup && allBots) ? MAX_UNATTENDED_MOVES : catchup ? 5 : 1;
  const deadline = performance.now() + CATCHUP_BUDGET_MS;
  const run = createTableRunner();
  for (let i = 0; i < limit && !s.round.result && due <= now; i++) {
    const seat = s.round.turn;
    if (!s.bots[seat] && s.soloPresenceUntil != null && s.soloPresenceUntil <= now) {
      replaceSeat(s, seat, 'disconnected');
      s.soloPresenceUntil = null;
    }
    const assisted = !s.bots[seat];
    const view = getTableBotObservation(s.round, seat);
    const memory = assisted && !isExternalModel(s.models[seat])
      ? memoryForReplacement(s.models[seat], s.history[seat]) : s.memory[seat];
    const next = !assisted && settingProof(s.round, seat)?.success
      ? {action:{type:'claim'}}
      : run({modelId:s.models[seat], view, memory});
    const source = assisted ? 'timeout' : row.seats[seat] ? 'substitute' : 'ai';
    move(row, next.action, now, next.memory, catchup && !finishing && !assisted ? due : now, source);
    if (assisted) s.lastTimedAction = {seat, revision:row.revision + 1};
    if (finishing && !s.round.result) s.dueAt = Math.max(now, revealUntil(s));
    due = s.dueAt;
    if (now < revealUntil(s) || performance.now() >= deadline) break;
  }
  return true;
}

// Settings edits and presence renewals advance storage without changing card choices.
// A move or substitution ends the contiguous window of playable revisions.
function firstPlayableRevision(row) {
  const change = row.state.lastTurnPreservingChange ?? row.state.lastPaceChange;
  return change?.revision === row.revision ? change.from : row.revision;
}

function preserveTurn(row) {
  row.state.lastTurnPreservingChange = {from:firstPlayableRevision(row), revision:row.revision + 1};
}

async function restoreFixedClock(row, save, now) {
  // Resume paused reserves and grant the initial reserve to games created
  // before banks existed. A concurrent reader must not start the clock twice.
  for (let retry = 0; !row.state.round.result && !row.state.bots.every(Boolean); retry++) {
    const state = row.state;
    const resume = state.autoPlay === false || !state.thinkingTime ||
      (!state.bots[state.round.turn] && state.turnDeadline == null);
    const missingPresence = state.soloPresenceUntil == null && state.bots.filter(bot => !bot).length === 1;
    if (!resume && !missingPresence) break;
    check(retry < 4, '차례가 바뀌었습니다. 다시 시도해 주세요.', 409);
    state.autoPlay = true;
    state.thinkingTime ??= state.bots.map(bot => bot ? 0 : THINKING_TIME_MS);
    if (resume && !state.bots[state.round.turn]) {
      state.turnDeadline = Math.max(now, revealUntil(state)) + state.thinkingTime[state.round.turn] +
        (state.pausedOvertimeMs ?? HUMAN_TURN_MS);
      state.dueAt = state.turnDeadline;
    }
    if (missingPresence) updateSoloPresence(state, now);
    delete state.pausedOvertimeMs;
    preserveTurn(row);
    row = await save(row);
  }
  return row;
}

async function changeTableSetting(row, input, save, now) {
  // Previously released hosts can still send the old settings request.
  if (input.op === 'auto-play' || input.op === 'room-auto-play') {
    check(typeof input.autoPlay === 'boolean', '10초 자동진행 설정을 확인해 주세요.');
    return row;
  }
  check(input.pace === normalizeGameSpeed(input.pace), '테이블 진행 속도를 확인해 주세요.');
  for (let retry = 0; ; retry++) {
    const state = row.state;
    check(!state.round.result, '이 판은 이미 끝났습니다.', 409);
    const previousPace = normalizeGameSpeed(state.pace);
    if (previousPace === input.pace) return row;
    check(retry < 4, '차례가 바뀌었습니다. 설정을 다시 선택해 주세요.', 409);
    if (state.bots[state.round.turn] && state.dueAt > now) {
      const start = Math.max(now, revealUntil(state));
      const remaining = Math.max(0, state.dueAt - start);
      state.dueAt = start + Math.round(remaining * paceMultiplier(input.pace) / paceMultiplier(previousPace));
    }
    state.pace = input.pace;
    preserveTurn(row);
    row = (await save(row)).hand;
  }
}

async function controlHand(input, id, db, hand, now, show) {
  const legacy = input.op === 'pace' || input.op === 'auto-play';
  if (!legacy) check(typeof input.credential === 'string' && /^[0-9a-f]{64}$/.test(input.credential) &&
    Number.isSafeInteger(input.term) && input.term>0, '방장 권한을 확인해 주세요.', 403);
  const proof = {legacy, id, credential:legacy ? null : input.credential, term:legacy ? null : input.term};
  const save = row => db.control(hand, proof, row);
  let context = await db.control(hand, proof);
  check(context?.hand, '해당 판을 찾을 수 없습니다.', 404);
  context.hand = await restoreFixedClock(context.hand, async row => (await save(row)).hand, now);
  if (input.op !== 'room-takeover') {
    const row = await changeTableSetting(context.hand, input, save, now);
    const receipt = await show(row, legacy ? id : null);
    return legacy ? receipt : {...receipt, publicGame:receipt.game};
  }
  for (let retry = 0; !context.hand.state.round.result; retry++) {
    const {hand:row, departedSeats} = context;
    // The database derives this list from the authorized host changes since
    // the deal. A client cannot nominate someone else's seat for substitution.
    const leaving = departedSeats.filter(seat => row.seats[seat] && !row.state.bots[seat]);
    if (!leaving.length) break;
    check(retry < 4, '차례가 바뀌었습니다. 다시 시도해 주세요.', 409);
    for (const seat of leaving) replaceSeat(row.state, seat, 'host-handoff');
    updateSoloPresence(row.state, now);
    if (leaving.includes(row.state.round.turn)) scheduleTurn(row.state, now);
    context = await save(row);
  }
  const receipt = await show(context.hand, null);
  return {...receipt, publicGame:receipt.game};
}

// All persistence goes through trusted, transactional RPCs. The original
// account roster is immutable even after a seat's bot flag changes.
export async function operateHand(input, accountId, db, now = Date.now(), playback) {
  check(input && typeof input === 'object' && !Array.isArray(input), '요청을 확인해 주세요.');
  const {op} = input;
  const roomControl = op === 'room-takeover' || op === 'room-pace' || op === 'room-auto-play';
  check(roomControl || ['ready','start','active','view','act','leave','pace','auto-play','watch','tick'].includes(op), '지원하지 않는 요청입니다.');
  const publicRead = op === 'watch' || op === 'tick';
  const id = accountId?.toLowerCase() ?? null;
  if (!roomControl && !publicRead) check(uuid(id), '이메일 인증 후 로그인해 주세요.', 401);
  if (op === 'active') return {handId:await db.active()};
  check(uuid(input.handId), '판 번호가 올바르지 않습니다.');
  const hand = input.handId.toLowerCase();
  function show(row, viewer) {
    const receipt = present(row, viewer, now);
    return playback ? playback(receipt, row.state.round, input.playCursor) : receipt;
  }
  if (roomControl || op === 'pace' || op === 'auto-play') return controlHand(input, id, db, hand, now, show);
  if (op === 'ready' || op === 'start') {
    const spec = manifestOf(input);
    const hash = await hashManifest(spec);
    const seat = spec.seats.indexOf(id);
    if (op === 'ready') {
      check(seat >= 0 || id === spec.host, '이 판의 참가 명단을 확인해 주세요.', 403);
      await db.ready(hand, spec.room, seat, hash);
      return {ready:true, seat};
    }
    check(id === spec.host, '방장만 판을 시작할 수 있습니다.', 403);
    return show(await startHand(db, hand, spec, hash, now), id);
  }

  let row = await db.read(hand);
  check(row, '해당 판을 찾을 수 없습니다.', 404);
  const seat = id ? row.seats.indexOf(id) : -1;
  if (!publicRead) check(seat >= 0 || row.host === id, '이 판의 참가 계정을 확인해 주세요.', 403);
  row = await restoreFixedClock(row, db.save, now);
  const state = row.state;
  let changed = false;
  if (op === 'leave') {
    // A concurrent move may win the first CAS. Retry a voluntary departure
    // until the database reports that this specific seat has a substitute.
    check(seat >= 0, '참가한 자리에서만 나갈 수 있습니다.', 403);
    for (let retry = 0; !row.state.round.result; retry++) {
      const s = row.state;
      const finish = input.finishIfAlone === true && !s.finishUnattended &&
        s.bots.every((bot, index) => bot || index === seat);
      if (s.bots[seat] && !finish) break;
      check(retry < 4, '차례가 바뀌었습니다. 다시 시도해 주세요.', 409);
      if (!s.bots[seat]) {
        replaceSeat(s, seat, 'left');
        updateSoloPresence(s, now);
        if (s.round.turn === seat) scheduleTurn(s, now);
      }
      if (finish) {
        s.finishUnattended = true;
        s.dueAt = Math.max(now, revealUntil(s));
      }
      row = await db.save(row);
    }
    if (row.state.finishUnattended) changed = advanceDue(row, now, true);
  } else if (op === 'act') {
    check(seat >= 0 && !state.bots[seat], '현재 이 자리에서 카드를 낼 수 없습니다.', 403);
    check(Number.isSafeInteger(input.revision), '판의 버전을 확인해 주세요.');
    const claiming = input.action?.type === 'claim';
    for (let retry = 0; !row.state.round.result &&
         input.revision >= firstPlayableRevision(row) && input.revision <= row.revision; retry++) {
      check(retry < 4, '설정이 변경되고 있습니다. 잠시 후 카드를 다시 내 주세요.', 409);
      check(!row.state.bots[seat] && row.state.round.turn === seat, '지금은 내 차례가 아닙니다.');
      check(now >= revealUntil(row.state), '딜미스 공개가 끝나면 공약할 수 있습니다.', 409);
      const deadline = turnDeadline(row.state);
      if (claiming) check(deadline === null || now < deadline, '세팅을 선언할 시간이 지났습니다.', 409);
      if (row.state.soloPresenceUntil != null) updateSoloPresence(row.state, now);
      if (deadline !== null && now >= deadline) advanceDue(row, now, false);
      else {
        move(row, input.action, now);
        (row.state.lastSeatInput ??= Array(5).fill(null))[seat]=now;
      }
      row = await db.save(row);
    }
    if (claiming) {
      const result = row.state.round.result;
      // Previous releases only permitted the declarer and did not store a claimant.
      check(result?.setting?.success && (result.setting.claimant ?? result.declarer) === seat,
        '차례가 바뀌었습니다. 현재 패를 확인해 주세요.', 409);
    }
  } else {
    const renew = op === 'view' && seat >= 0 && !state.bots[seat] && !state.round.result &&
      state.soloPresenceUntil != null && state.soloPresenceUntil - now <= 45_000;
    if (renew) updateSoloPresence(state, now);
    changed = advanceDue(row, now, op === 'tick');
    if (renew && !changed) {
      preserveTurn(row);
      changed = true;
    }
  }
  if (changed) row = await db.save(row);
  if (op === 'tick') return {handId:hand, revision:row.revision, settled:row.settled};
  return show(row, publicRead ? null : id);
}
