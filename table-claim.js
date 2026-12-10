import {DECK, jokerActive, leadSuit, legalPlays, mighty, strength, winningPlay} from './engine.js';

// Only facts the leader can observe are passed to the solver or its cache.
export function settingPosition(round) {
  const {phase,turn,declarer,trickNo,bid,rules,call,friendKnown} = round;
  return {phase,turn,declarer,trickNo,bid:{suit:bid.suit},rules:{...rules},trick:[...round.trick],
    hand:[...(round.hands?.[turn] ?? round.hand ?? [])],
    discarded:turn===declarer ? [...(round.discarded ?? [])] : [],
    call:call ? {...call} : null,friendKnown:!!friendKnown,friend:friendKnown ? round.friend : null,
    playedTricks:(round.playedTricks ?? []).map(t=>({cards:t.cards.map(p=>({...p}))}))};
}

function domains(v, unseen) {
  const excluded=Array.from({length:5},()=>new Set()), master=mighty(v.bid.suit);
  for (const {cards} of v.playedTricks) {
    const before=[];
    for (const p of cards) {
      // Mighty and Joker can ignore the led suit, so neither proves a void.
      if (Number.isInteger(p.seat) && before.length && p.card!==master && p.card!=='JK') {
        const follow=leadSuit(before);
        if (follow && p.card[0]!==follow) excluded[p.seat].add(follow);
        if (before[0].jokerCall) excluded[p.seat].add('JK');
      }
      before.push(p);
    }
  }
  return unseen.map(c=>[0,1,2,3,4].filter(s=>s!==v.turn && !excluded[s].has(c) && !excluded[s].has(c[0]))
    .concat(v.turn===v.declarer && v.discarded.length===3 ? [] : [5]));
}

const cutoff=Symbol('inconclusive');
export function analyzeSetting(round,{maxWork=36000}={}) {
  if (round.phase!=='play' || !Number.isInteger(round.turn) || round.trick.length) {
    throw new Error('선을 잡고 첫 카드를 내기 전인 플레이어만 세팅을 판정할 수 있습니다.');
  }
  const v=settingPosition(round), own=v.hand, n=own.length, trump=v.bid.suit, master=mighty(trump);
  if (!n) throw new Error('손패가 비어 있습니다.');
  const known=new Set([...own,...v.discarded,...v.playedTricks.flatMap(t=>t.cards.map(p=>p.card))]);
  const unseen=DECK.filter(c=>!known.has(c)), possible=domains(v,unseen), full=(1<<n)-1;
  const where=c=>possible[unseen.indexOf(c)] ?? [], live=c=>where(c).some(s=>s!==5);
  const teamCard=c=>{
    if (v.turn===v.declarer && v.call?.kind==='card' && v.call.card===c) return true;
    if (!v.friendKnown && v.call?.kind!=='none' && !own.includes(v.call?.card)) return false;
    const ally=s=>s===v.declarer || s===(own.includes(v.call?.card) ? v.turn : v.friend);
    return where(c).every(s=>s===5 || ally(s)===ally(v.turn));
  };
  let work=0;
  const spend=()=>{if (++work>maxWork) throw cutoff;};
  const ordinary=unseen.filter(c=>c!=='JK' && c!==master && live(c));
  const trumps=ordinary.filter(c=>c[0]===trump);
  const held=mask=>own.filter((_,i)=>mask&(1<<i));
  const state=(i,trick=[])=>({rules:v.rules,bid:v.bid,trickNo:v.trickNo+i,trick});
  const failed=new Set();
  // Count how many trumps ANY ONE opponent might still hold, even if the
  // actual K and Q are split. Do not count a forced draw with free specials.
  function solo(mask,maxTrumps,joker) {
    spend();
    if (!mask) return [];
    const key=(mask*11+maxTrumps)*2+Number(joker);
    if (failed.has(key)) return null;
    const h=held(mask), st=state(n-h.length);
    for (const move of legalPlays(st,h)) {
      const trick=[move], active=jokerActive(st,trick), val=strength(move.card,trump,trick,active);
      if (move.card==='JK' && !active || move.jokerCall && !joker) continue;
      if (joker && strength('JK',trump,trick,active)>val) continue;
      if (ordinary.some(c=>(maxTrumps||c[0]!==trump) && strength(c,trump,trick,active)>val)) continue;
      const next=solo(mask^(1<<own.indexOf(move.card)),Math.max(0,maxTrumps-Number(leadSuit(trick)===trump && !joker)),joker && !move.jokerCall);
      if (next) return [move,...next];
    }
    failed.add(key); return null;
  }

  // Generate each possible placement (including unknown burials) once and
  // eliminate any fixed line for which even ONE legal player response fails.
  function exact() {
    if (n>3 || !v.call || v.trickNo+n!==11) throw cutoff;
    const buried=unseen.length-4*n;
    if (buried<0 || buried>3 || v.turn===v.declarer && buried!==3-v.discarded.length) throw cutoff;
    const limits=Array(5).fill(n).concat(buried); limits[v.turn]=0;
    const hands=Array.from({length:6},()=>[]); hands[v.turn]=[...own];
    const cards=unseen.map((c,i)=>[c,possible[i]]).sort((a,b)=>a[1].length-b[1].length);
    function valid(line,friend) {
      const attack=s=>s===v.declarer || s===friend;
      function turn(i,seat,trick) {
        spend();
        const st=state(i,trick), h=hands[seat];
        let options=legalPlays(st,h);
        if (seat===v.turn) options=options.filter(p=>p.card===line[i].card &&
          (trick.length || p.suit===line[i].suit && p.jokerCall===line[i].jokerCall));
        if (!options.length) return false;
        return options.every(move=>{
          const nextTrick=[...trick,{seat,...move}], at=h.indexOf(move.card);
          h.splice(at,1);
          let good;
          if (nextTrick.length===5) {
            const winner=winningPlay(st,nextTrick).seat;
            good=attack(winner)===attack(v.turn) && (i+1===n || turn(i+1,winner,[]));
          } else good=turn(i,(seat+1)%5,nextTrick);
          h.splice(at,0,move.card);
          return good;
        });
      }
      return turn(0,v.turn,[]);
    }
    let candidates=[];
    function lines(mask,prefix) {
      spend();
      if (!mask) {candidates.push(prefix);return;}
      for (const move of legalPlays(state(prefix.length),held(mask))) {
        lines(mask^(1<<own.indexOf(move.card)),[...prefix,move]);
      }
    }
    lines(full,[]);
    let worlds=0;
    function world(i) {
      spend();
      if (!candidates.length) return;
      if (i===cards.length) {
        if (v.call.kind==='first' && !v.friendKnown) throw cutoff;
        const holder=v.call.kind==='card' ? hands.findIndex(h=>h.includes(v.call.card)) : -1;
        const friend=v.friendKnown ? v.friend : holder>=0 && holder<5 && holder!==v.declarer ? holder : null;
        worlds++;
        candidates=candidates.filter(line=>valid(line,friend));
        return;
      }
      const [c,dest]=cards[i];
      for (const s of dest) if (hands[s].length<limits[s]) {
        hands[s].push(c);world(i+1);hands[s].pop();
        if (!candidates.length) break;
      }
    }
    world(0);
    if (!worlds) throw cutoff;
    return candidates[0] ?? null;
  }

  try {
    spend();spend();
    if (!live(master)) {
      const line=solo(full,Math.min(n,trumps.length),live('JK'));
      if (line) return {success:true,line};
    }
    // All our cards are ordinary trump. Any one of them is legal whatever
    // suit a winning partner leads. Every card capable of beating our
    // weakest trump must either be gone or necessarily belong to our team.
    if (own.every(c=>c[0]===trump && c!==master) &&
        (!live(master)||teamCard(master)) &&
        (!live('JK')||teamCard('JK')||Array.from({length:n},(_,i)=>!jokerActive(state(i),[])).every(Boolean))) {
      const trick=[{card:own[0]}], low=Math.min(...own.map(c=>strength(c,trump,trick,false)));
      if (trumps.every(c=>strength(c,trump,trick,false)<low || teamCard(c))) {
        return {success:true,line:own.map(card=>({card})),teamSweep:true};
      }
    }
    // Lead a side-suit winner while every remaining card of ours is a top trump.
    // If a partner overtakes the first card, even their least helpful return
    // must lose to our trump or be won by our own side. No sampled deal is used.
    if (n>=2 && v.call && !(v.call.kind==='first' && !v.friendKnown)) {
      const enemies=unseen.filter(c=>live(c) && !teamCard(c));
      for (const move of legalPlays(state(0),own)) {
        if (move.card===master || move.card==='JK' || move.card[0]===trump) continue;
        const tail=own.filter(c=>c!==move.card);
        if (!tail.every(c=>c[0]===trump && c!==master)) continue;
        const lead=[move], active=jokerActive(state(0),lead);
        if (enemies.some(c=>strength(c,trump,lead,active)>strength(move.card,trump,lead,active))) continue;
        if (enemies.includes(master) || (enemies.includes('JK') && tail.some((_,j)=>jokerActive(state(j+1),[])))) continue;
        const low=Math.min(...tail.map(c=>strength(c,trump,lead,false)));
        if (enemies.some(c=>c[0]===trump && strength(c,trump,lead,false)>low)) continue;
        return {success:true,line:[move,...tail.map(card=>({card}))],teamSweep:true};
      }
    }
    const line=exact();
    return line ? {success:true,line,teamSweep:true} : {success:false};
  } catch(e) {if(e!==cutoff) throw e;return {success:false,indeterminate:true};}
}
export function canSweepRemaining(round) {return analyzeSetting(round).success;}
