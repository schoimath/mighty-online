import {applyAction as applyEngineAction, legalPlays, pointsIn, sortHand} from './engine.js';

export function canDeclareSetting(state, seat) {
  return state.phase === 'play' && Number.isInteger(seat) && seat >= 0 && seat < state.hands.length &&
    seat === state.turn && state.trick.length === 0 &&
    state.trickNo < 10 && state.hands[seat].length > 1 && !state.settingAwaitingFriend;
}

function finishSetting(state, claimant, success, friendTrick = []) {
  const {declarer, scores} = state;
  const remainingTricks = state.hands[claimant].length + Number(friendTrick.length > 0);
  const remaining = [...state.hands.flat(), ...friendTrick.map(play => play.card)].filter(card => pointsIn([card]));
  if (success) {
    scores[claimant] += remaining.length;
    state.captured[claimant].push(...remaining);
    // The claimant personally wins the first trick in every proven opening
    // sweep. Card friends were already assigned privately at declaration.
    if (state.trickNo === 1 && state.call?.kind === 'first') {
      state.friend = claimant === declarer ? null : claimant;
    }
  } else {
    // Nobody won these in a played trick. Keep them in a team pool, so no
    // defender acquires another seat's private cards on their visible pile.
    state.settingOppositionPile = sortHand(remaining);
  }
  scores[declarer] += pointsIn(state.discarded);
  const friend = state.friend;
  const points = scores[declarer] + (friend == null ? 0 : scores[friend]);
  state.hands = state.hands.map(() => []);
  state.phase = 'result';
  state.turn = null;
  state.friendKnown = true;
  state.result = {won:points >= state.bid.points, points, target:state.bid.points, declarer, friend,
    ...(state.rules?.doubleMisdeal === true && state.misdealCount > 0 ? {misdealDoubles:state.misdealCount} : {}),
    setting:{success, ...(success ? {claimant} : {}), remainingTricks, remainingPoints:remaining.length}};
  return state;
}

// A verdict comes exclusively from the host's solver, never a network action.
export function resolveSetting(state, seat, verdict) {
  if (!canDeclareSetting(state, seat)) throw new Error('세팅은 1~9번째 트릭에서 선을 잡은 사람이 첫 카드를 내기 전에 선언할 수 있습니다.');
  if (verdict?.success !== true) throw new Error('남은 트릭을 모두 딸 수 있다고 확인된 경우에만 세팅할 수 있습니다.');
  // Both settlement paths consume the hands. Only publish this snapshot after success.
  const remainingHands = state.hands.map(h => [...h]);
  const hand = [...remainingHands[seat]];
  if (!Array.isArray(verdict.line) || verdict.line.length !== hand.length) throw new Error('세팅 카드 순서가 올바르지 않습니다.');
  const line = [];
  for (const move of verdict.line) {
    const legal = legalPlays({...state, trickNo:state.trickNo + line.length}, hand).find(play =>
      play.card === move?.card && play.suit === move.suit && play.jokerCall === move.jokerCall);
    if (!legal) throw new Error('세팅 카드 순서가 올바르지 않습니다.');
    hand.splice(hand.indexOf(legal.card), 1);
    line.push(legal);
  }
  if (verdict.teamSweep) {
    // Settlement only, AFTER certification: use the real deal to assign the
    // remaining honors to legal winners. Do not publish hypothetical replies
    // or append them to recorded history. Older personal sweeps are unchanged.
    const simulated = {...state,hands:state.hands.map(h=>[...h]),scores:[...state.scores],
      captured:state.captured.map(p=>[...p]),trick:[],playedTricks:[]};
    const remainingPoints=pointsIn(state.hands.flat());
    while (simulated.phase==='play') {
      const who=simulated.turn, choices=legalPlays(simulated,simulated.hands[who]);
      const planned=line[simulated.trickNo-state.trickNo];
      const move=who===seat ? choices.find(p=>p.card===planned.card &&
        (simulated.trick.length || (p.suit===planned.suit && p.jokerCall===planned.jokerCall))) : choices[0];
      if (!move) throw new Error('세팅 순서를 진행할 수 없습니다.');
      applyEngineAction(simulated,who,{type:'play',...move});
    }
    const attack = s => s===state.declarer || s===simulated.friend;
    if (simulated.playedTricks.some(t=>attack(t.winner)!==attack(seat))) throw new Error('세팅 결과를 확인할 수 없습니다.');
    Object.assign(state,{settingHands:remainingHands,scores:simulated.scores,captured:simulated.captured,hands:simulated.hands,
      phase:'result',turn:null,friendKnown:true,friend:simulated.friend,result:{...simulated.result,
        ...(state.rules?.doubleMisdeal && state.misdealCount>0 ? {misdealDoubles:state.misdealCount} : {}),
        setting:{success:true,teamSweep:true,claimant:seat,remainingTricks:line.length,remainingPoints,line}}});
    return state;
  }
  finishSetting(state, seat, true);
  state.result.setting.line = line;
  state.settingHands = remainingHands;
  return state;
}

// Complete a penalty already recorded by an older version before the first friend was known.
// The engine judges the opening trick and determines its friend normally.
// Restore the previous piles because the claim had already awarded every
// unplayed honor, including the ones used for that trick, to the opposition.
export function finishSettingFriendTrick(state, seat, action) {
  const scores = state.scores.slice();
  const captured = state.captured.map(pile => pile.slice());
  applyEngineAction(state, seat, action);
  state.scores = scores;
  state.captured = captured;
  state.settingAwaitingFriend = false;
  state.trickNo = state.lastTrick.number;
  state.lastTrick.points = 0;
  return finishSetting(state, state.declarer, false, state.lastTrick.cards);
}
