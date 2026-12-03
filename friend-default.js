import {DECK, mighty} from './engine.js';

// The declarer knows all thirteen cards, including the three being buried.
export function preferredFriendCard(trump, ownCards) {
  const outside = card => !ownCards.has(card);
  return [mighty(trump), 'JK'].find(outside) ??
    DECK.findLast(card => card[0] === trump && outside(card));
}
