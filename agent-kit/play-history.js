export {jokerWasPlayed as hasJokerBeenPlayed} from '../table-joker.js';

// A successful first-trick or card call can still leave the declarer playing solo.
export function getPublicFriendSeat({contract, friendReveal}) {
  const seat = friendReveal?.kind === 'first' ? friendReveal.winner : friendReveal?.playedBy;
  return seat == null || seat === contract.seat ? null : seat;
}

export function getOwnRole(observations) {
  const {seat, contract, call, friendReveal, hand} = observations;
  if (seat === contract.seat) return 'declarer';
  if (friendReveal) return seat === getPublicFriendSeat(observations) ? 'friend' : 'opposition';
  if (call.kind === 'first') return 'unknown';
  return call.kind === 'card' && hand.includes(call.card) ? 'friend' : 'opposition';
}
