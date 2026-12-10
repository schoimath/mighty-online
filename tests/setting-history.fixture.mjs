import {DECK, pointsIn} from '../engine.js';

// Synthetic endgames list the cards already seen, without inventing any
// seat-specific voids. Live engine games separately cover complete histories.
export function withSeenCards(state) {
  const out = DECK.filter(c=>!state.hands.flat().includes(c));
  if (!state.discarded?.length) {
    state.discarded=[...out].sort((a,b)=>pointsIn([a])-pointsIn([b])).slice(0,3);
  }
  const seen=out.filter(c=>!state.discarded.includes(c));
  state.playedTricks=[];
  while(seen.length) state.playedTricks.push({cards:seen.splice(0,5).map(card=>({card}))});
  return state;
}
