import {validSettingHands} from './setting-hands.js';
import {pointsIn} from './engine.js';

// Only the signed-in seat's live projection is a source. In particular, never
// serialize the receipt, the host's publicGame, a room snapshot or engine state.
const seat = n => Number.isInteger(n) && n >= 0 && n < 5;
const card = s => typeof s === 'string' && /^(?:[SHDC](?:[2-9]|10|[JQKA])|JK)$/.test(s);
const suit = s => ['S','H','D','C'].includes(s);
const cards = xs => Array.isArray(xs) ? xs.filter(card) : [];
const five = fn => Array.from({length:5}, (_,i) => fn(i));
const handId = id => typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);
const uuidKey = x => handId(x?.handId) && seat(x?.seat) ? x.handId + ':' + x.seat : '';
export function personalReplayKey(x) {
  return !x || typeof x !== 'object' || ('game' in x && x.game?.seat !== x.seat) ? '' : uuidKey(x);
}
const bid = b => b && seat(b.seat) && (suit(b.suit) || b.suit === 'N') && Number.isInteger(b.points) &&
  b.points >= 13 && b.points <= 20 ? {seat:b.seat, suit:b.suit, points:b.points} : null;
const call = c => c?.kind === 'none' || c?.kind === 'first' ? {kind:c.kind} :
  c?.kind === 'card' && card(c.card) ? {kind:'card',card:c.card} : null;
const move = m => !card(m?.card) ? null : {card:m.card, ...(suit(m.suit) ? {suit:m.suit} : {}),
  ...(m.jokerCall === true ? {jokerCall:true} : {})};
const moves = xs => Array.isArray(xs) ? xs.flatMap(m => seat(m?.seat) && move(m) ? [{seat:m.seat,...move(m)}] : []) : [];
const bidEvents = g => Array.isArray(g.bidHistory) ? g.bidHistory.flatMap(b => seat(b?.seat) && b.pass === true ?
  [{type:'pass',seat:b.seat}] : bid(b) ? [{type:'bid',...bid(b)}] : []) : [];
const same = (x,y) => JSON.stringify(x) === JSON.stringify(y);
const phaseOK = p => ['bid','discard','friend','play','result'].includes(p);
const small = (n,max) => Number.isInteger(n) && n >= 0 && n <= max;
function result(r) {
  if (!r || !small(r.points,20) || !small(r.target,20) || r.target < 13 || !seat(r.declarer) ||
      (r.friend !== null && !seat(r.friend)) || typeof r.won !== 'boolean') return null;
  const s = r.setting;
  return {won:r.won, points:r.points, target:r.target, declarer:r.declarer, friend:seat(r.friend) ? r.friend : null,
    ...(Number.isSafeInteger(r.misdealDoubles) && r.misdealDoubles > 0 ? {misdealDoubles:r.misdealDoubles} : {}),
    ...(s && typeof s.success === 'boolean' ? {setting:{success:s.success, ...(seat(s.claimant) ? {claimant:s.claimant} : {}),
      ...(small(s.remainingTricks,10) ? {remainingTricks:s.remainingTricks} : {}),
      ...(small(s.remainingPoints,20) ? {remainingPoints:s.remainingPoints} : {}),
      ...(s.teamSweep===true ? {teamSweep:true} : {}),
      ...(Array.isArray(s.line) ? {line:s.line.slice(0,10).map(move).filter(Boolean)} : {})}} : {})};
}

function position(g, old) {
  const me = g.seat, d = seat(g.declarer) ? g.declarer : null, personal = cards(g.hand);
  const oldKitty = old?.dealNo === g.dealNo && old.declarer === me ? old.kitty : null;
  const c = call(g.call), known = g.friendKnown === true;
  const fr = known && seat(g.friend) ? g.friend : g.selfRole === 'friend' ? me : null;
  return {phase:g.phase, dealNo:g.dealNo, trickNo:g.trickNo, turn:seat(g.turn) ? g.turn : null, seat:me,
    hands:five(i => i === me ? personal : null), counts:five(i => small(g.counts?.[i],13) ? g.counts[i] : 0),
    kitty:d === me ? (g.phase === 'discard' && cards(g.incomingCards).length === 3 ? cards(g.incomingCards) : oldKitty) : null,
    discarded:d === me ? cards(g.discarded) : null, declarer:d, bid:bid(g.bid), call:c, friend:fr,
    friendKnown:known || fr === me || (me === d && c?.kind === 'card' && [...personal,...cards(g.discarded)].includes(c.card)),
    publicFriendKnown:known, table:moves(g.trick), winner:null, trickPoints:null,
    captured:five(i => d === i || (known && fr === i) ? null : cards(g.captured?.[i]).filter(c => pointsIn([c]))),
    jokerPlayed:g.jokerPlayed === true, result:g.phase === 'result' ? result(g.result) : null};
}
function completed(receipt, previous) {
  const g = receipt.game, t = g.lastTrick, seen = new Map();
  function add(t,plays) {
    if (!t || !Number.isInteger(t.number) || t.number < 1 || t.number > 10 || !seat(t.winner)) return;
    if (plays.length === 5 && new Set(plays.map(p=>p.seat)).size === 5 && new Set(plays.map(p=>p.card)).size === 5)
      seen.set(t.number,{number:t.number,winner:t.winner,cards:plays});
  }
  if (t) {
    add(t,moves(t.cards));
    if (!seen.has(t.number) && t.number === previous?.trickNo && previous?.table?.length === 4)
      add(t,[...previous.table,...moves([t.finalPlay])]);
  }
  for (const t of Array.isArray(receipt.recentTricks) ? receipt.recentTricks : []) add(t,moves(t?.cards));
  return seen;
}
function initial(p, own, firstSeat) {
  return {...p, phase:'bid', trickNo:1, turn:firstSeat, hands:five(i => i === p.seat ? own : null),
    counts:five(()=>10),kitty:null,discarded:null,bid:null,declarer:null,call:null,friendKnown:false,friend:null,
    publicFriendKnown:false,captured:five(()=>[]),jokerPlayed:false,table:[],winner:null,trickPoints:null,result:null};
}
function throughPlays(prev, p, seen) {
  let last = prev;
  const frames = [];
  const setting = p.result?.setting;
  const end = p.phase === 'result' && !setting ? 10 : p.trickNo;
  for (let n = prev.trickNo; n <= end; n++) {
    if (n === prev.trickNo && prev.table.length === 5) continue;
    const complete = seen.get(n), row = complete?.cards ?? (n === end ? p.table : null);
    const offset = n === prev.trickNo ? prev.table.length : 0;
    if (!row || (n < end && !complete) || (!setting && p.phase === 'result' && n === 10 && !complete) ||
        (offset && !same(row.slice(0,offset),prev.table))) return null;
    for (let i = offset; i < row.length; i++) {
      const m = row[i], table = row.slice(0,i+1), winner = i === 4 ? complete?.winner : null;
      if (m.seat === last.seat && !last.hands[last.seat].includes(m.card)) return null;
      const reveal = !last.publicFriendKnown && ((last.call?.kind === 'card' && m.card === last.call.card) ||
        (last.call?.kind === 'first' && n === 1 && seat(winner)));
      const who = last.call?.kind === 'first' ? winner : m.seat;
      const friend = reveal ? (who === last.declarer ? null : who) : last.friend;
      const known = last.publicFriendKnown || reveal, wins = seat(winner);
      const honors = wins ? table.map(m=>m.card).filter(c=>pointsIn([c])) : [];
      const captured = last.captured.map((pile,j)=>j === last.declarer || (known && j === friend) ? null :
        wins && j === winner ? [...(pile ?? []),...honors] : pile);
      last = {...last, event:{type:'play',...m}, phase:'play',turn:wins ? winner : (m.seat+1)%5,trickNo:n,table,
        winner:wins ? winner : null,trickPoints:wins ? honors.length : null,captured,
        hands:last.hands.map((hand,j)=>j === m.seat && hand ? hand.filter(c=>c!==m.card) : hand),
        counts:last.counts.map((k,j)=>k-Number(j===m.seat)),friend,publicFriendKnown:known,
        friendKnown:last.friendKnown || known,jokerPlayed:last.jokerPlayed || m.card==='JK'};
      frames.push(last);
    }
  }
  // Unlike a claim, a played trick consumes exactly the cards in the projection.
  if (!setting && (!same([...last.hands[p.seat]].sort(),[...p.hands[p.seat]].sort()) || !same(last.counts,p.counts))) return null;
  return frames;
}

export function appendPersonalReplay(previous, receipt, now = Date.now()) {
  const g = receipt?.game, key = personalReplayKey(receipt);
  if (!key || !g || !phaseOK(g.phase) || !Number.isInteger(g.dealNo) || g.dealNo < 1 ||
      !Number.isInteger(g.trickNo) || g.trickNo < 1 || g.trickNo > 10 || !Number.isSafeInteger(receipt.revision) ||
      receipt.revision < 0 || !Array.isArray(g.hand) || !Array.isArray(g.counts) || g.counts.length !== 5 ||
      (previous && (key !== personalReplayKey(previous) || previous.kind !== 'official-personal' ||
      previous.status === 'complete' || receipt.revision < previous.revision))) return previous ?? null;
  if (g.misdealRevealPending && previous?.revision === receipt.revision) return previous;
  const stamp = Number.isFinite(now) ? now : Date.now(), past = previous?.steps ?? [], steps = [...past];
  let last = steps.at(-1), partial = previous?.partial ?? false;
  if (previous?.revision === receipt.revision && !(last?.event.type === 'misdeal' && g.dealNo === last.dealNo + 1)) return previous;
  if ((last && g.dealNo < last.dealNo) || (g.phase === 'result' && !result(g.result))) return previous ?? null;
  const reveal = g.phase === 'result' && g.result?.setting?.success === true &&
    validSettingHands(g.settingHands,g.result.setting.remainingTricks) ? g.settingHands.map(h=>h.slice()) : null;
  const add = (pos, event) => {
    last = {...pos,event};
    if (reveal && (event.type === 'claim' || event.type === 'result')) last.settingHands = reveal;
    steps.push(last);
  };
  const save = () => {
    if (!steps.length) return previous ?? null;
    if (previous && steps.length === past.length && partial === previous.partial && receipt.revision === previous.revision) return previous;
    const settledScore = g.phase === 'result'
      ? (receipt.mySettlementSeat === g.seat && Number.isSafeInteger(receipt.myDelta) ? receipt.myDelta : receipt.deltas?.[g.seat])
      : null;
    return {kind:'official-personal',format:1,handId:receipt.handId,seat:g.seat,
      ...(Number.isSafeInteger(settledScore) ? {settledScore} : {}),
      names:previous?.names ?? five(i => typeof receipt.names?.[i] === 'string' ? receipt.names[i].slice(0,100) : (i+1)+'번 자리'),
      firstSeen:previous?.firstSeen ?? stamp,updatedAt:Math.max(previous?.updatedAt ?? stamp,stamp),revision:receipt.revision,
      status:steps.at(-1).event.type === 'result' ? 'complete' : 'recording',partial,steps};
  };
  const newDeal = !last || last.dealNo !== g.dealNo;
  if (newDeal && last && last.event.type !== 'misdeal') {
    const m = g.lastMisdeal;
    if (g.dealNo === last.dealNo + 1 && g.redealReason === 'misdeal' && m?.dealNo === last.dealNo && seat(m.seat)) {
      if (last.turn !== m.seat) partial = true;
      const shown = cards(m.hand);
      const disclosed = g.misdealRevealPending === true && Array.isArray(m.hand) && m.hand.length === 10 &&
        shown.length === 10 && new Set(shown).size === 10;
      add({...last,turn:null},{type:'misdeal',seat:m.seat,...(Number.isInteger(m.points)?{points:m.points}:{}),
        ...(disclosed ? {hand:shown} : {})});
    }
    else if (g.dealNo === last.dealNo+1 && g.redealReason === 'allPass' && last.phase === 'bid' && seat(last.turn) &&
      steps.filter(s=>s.dealNo===last.dealNo && s.event.type==='pass').length === 4 && !last.bid)
      add({...last,turn:null},{type:'pass',seat:last.turn});
    else partial = true;
  }
  if (g.misdealRevealPending) return save(); // Its empty hand is a curtain, not the new deal.
  const p = position(g,newDeal ? null : last), history = bidEvents(g);
  const seen = completed(receipt,newDeal ? null : last);
  function snapshot() {
    partial = true;
    const observedTricks = [...seen.values()].filter(x => !steps.some(s=>s.dealNo === p.dealNo &&
      ((s.winner!==null && s.trickNo===x.number) || s.event.observedTricks?.some(t=>t.number===x.number))))
      .sort((a,b)=>a.number-b.number);
    add(p,{type:'snapshot', ...(observedTricks.length ? {observedTricks} : {}),
      ...(newDeal && history.length ? {observedBids:history} : {})});
  }
  if (newDeal) {
    const own = p.hands[g.seat];
    const original = p.phase === 'bid' ? own : p.phase === 'discard' && p.declarer === p.seat && p.kitty ? own.filter(c=>!p.kitty.includes(c)) :
      ['discard','friend'].includes(p.phase) && p.declarer !== p.seat ? own : null;
    const first = seat(receipt.firstSeat) ? receipt.firstSeat : history[0]?.seat ?? (p.phase==='bid' ? p.turn : null);
    if (!original || original.length !== 10 || !seat(first)) {
      snapshot();
      if (p.result) add(p,{type:'result'});
      return save();
    }
    if (!last && p.dealNo > 1) partial = true;
    add(initial(p,original,first),{type:'deal',firstSeat:first,...(['misdeal','allPass'].includes(g.redealReason) ? {reason:g.redealReason} : {})});
  }
  if (last.phase === 'bid') {
    const recorded = steps.filter(s=>s.dealNo===p.dealNo && ['bid','pass'].includes(s.event.type));
    for (let i=recorded.length;i<history.length;i++) {
      const e = history[i], contract = e.type === 'bid' ? bid(e) : last.bid;
      add({...last, bid:contract, turn:history[i+1]?.seat ?? (p.phase === 'bid' ? p.turn : p.declarer)},e);
    }
    if (p.phase !== 'bid') {
      const tail = last, mine = p.seat === p.declarer;
      if (p.phase === 'discard') {
        // The final announcement and the kitty arrive together in this projection.
        if (steps.length > past.length && ['bid','pass'].includes(tail.event.type)) steps[steps.length-1] = last = {...p,event:tail.event};
        else if (tail.phase !== 'discard') add(p,{type:'snapshot'});
        return save();
      }
      const prepped = mine && p.phase !== 'friend' && (p.trickNo !== 1 || p.table.length || p.result) ? null : (mine ? p.hands[p.seat] : tail.hands[p.seat]);
      if (!prepped) {snapshot(); if (p.result) add(p,{type:'result'}); return save();}
      if (mine) partial = true; // the private kitty receipt was missed
      add({...tail,phase:'friend',bid:p.bid,declarer:p.declarer,turn:p.declarer,discarded:p.discarded,
        hands:five(i=>i===p.seat?prepped:null),captured:five(i=>i===p.declarer?null:[])},
        {type:'discard',seat:p.declarer,contract:p.bid,...(mine ? {cards:p.discarded} : {})});
    }
  }
  if (last.phase === 'discard' && p.phase !== 'discard') {
    const mine = p.seat === p.declarer, prepared = mine ? last.hands[p.seat].filter(c=>!p.discarded.includes(c)) : last.hands[p.seat];
    add({...last,phase:'friend',bid:p.bid,discarded:p.discarded,hands:five(i=>i===p.seat ? prepared : null),counts:five(()=>10)},
      {type:'discard',seat:p.declarer,contract:p.bid,...(mine ? {cards:p.discarded} : {})});
  }
  if (last.phase === 'friend' && ['play','result'].includes(p.phase) && p.call) {
    const none = p.call.kind === 'none', own = p.call.kind==='card' && last.hands[p.seat].includes(p.call.card);
    const self = own && p.declarer!==p.seat;
    add({...last,phase:'play',call:p.call,publicFriendKnown:none,friendKnown:none || own ||
      (last.declarer===p.seat && p.call.kind==='card' && last.discarded?.includes(p.call.card)),friend:self ? p.seat : null},
      {type:'friend',seat:p.declarer,...p.call});
  }
  if (last.phase === 'play' && ['play','result'].includes(p.phase)) {
    const frames = throughPlays(last,p,seen);
    if (frames) { for (const f of frames) add(f,f.event); }
    else if (!(last.event.type==='snapshot' && same(last.table,p.table) && last.trickNo===p.trickNo && !p.result)) snapshot();
    if (frames && p.result?.setting && seat(p.result.setting.claimant)) {
      const s = p.result.setting;
      add({...p,phase:'play',turn:null,hands:last.hands,counts:last.counts,result:null,table:[]},
        {type:'claim',seat:s.claimant,line:s.line ?? []});
    }
  }
  if (p.result) add(last.event.type === 'claim' ? {...p,hands:last.hands,counts:last.counts} : p,{type:'result'});
  return save();
}

export function personalReplayStep(record,index) {
  if (record?.kind !== 'official-personal' || record.format !== 1 || !Number.isInteger(index) || index < 0 || index >= record.steps.length) return null;
  return structuredClone(record.steps[index]);
}
