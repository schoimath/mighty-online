import {withJokerStatus} from '../table-joker.js';
import {cardPoints} from '../engine.js?v=1.2.20261202021008';
import {getOwnRole, getPublicFriendSeat, hasJokerBeenPlayed} from '../agent-kit/play-history.js?v=1.2.20261202021008';
import {conserveMightyOnTrumpAce, conserveOpeningJoker, protectCalledJoker} from '../table-tactics.js?v=1.2.20261202021008';
import {preferTrumpLead} from '../table-trump-lead.js';
import {preferSideAcePlan} from '../table-side-ace.js?v=1.2.20261202021008';
import {coordinateFriendPlay} from '../table-friend-play.js?v=1.2.20261202021008';

// The existing table policies also evaluate play turns. Populate the pre-play
// constants their feature encoders expect from the public preparation inputs.
export function tableStrategyView({scoringVersion, ...rules}, observations, situation) {
  return {...observations, rules, scoringVersion, phase:situation, turn:observations.seat,
    selfRole:observations.declarer === observations.seat ? 'declarer' : 'unknown',
    call:null, friend:null, friendKnown:false, trick:[], trickNo:1, lastTrick:null, playedTricks:[], jokerPlayed:false};
}

function visibleLastTrick(lastTrick, covered, trick) {
  if (!lastTrick || !covered(lastTrick.winner)) return lastTrick;
  const recent = {number:lastTrick.number, winner:lastTrick.winner, cards:[], points:null};
  // Trained models saw the final card before the covered trick was swept up.
  if (!trick.length) recent.finalPlay = lastTrick.cards.at(-1);
  return recent;
}

// Restore features used by the trained table models from the same facts every P receives.
export function tablePlayView({scoringVersion, ...rules}, observations) {
  const {seat, hand, contract, playedTricks:history, trick} = observations;
  const declarer = contract.seat;
  const friend = getPublicFriendSeat(observations);
  const covered = player => player === declarer || player === friend;
  const captured = Array.from({length:5}, () => []);
  const playedTricks = history.map(({winner, cards}, index) => {
    const scoringCards = cards.map(play => play.card).filter(cardPoints);
    if (!covered(winner)) captured[winner].push(...scoringCards);
    return {number:index + 1, winner, cards, points:scoringCards.length};
  });
  // The actor has not yet played this trick. Each earlier player holds one card fewer.
  const counts = Array(5).fill(hand.length);
  for (const play of trick) counts[play.seat]--;
  return {...observations, rules, scoringVersion, phase:'play', turn:seat, bid:contract, declarer,
    counts, friend, friendKnown:observations.friendReveal !== null, selfRole:getOwnRole(observations),
    captured, playedTricks, scores:captured.map((cards, player) => covered(player) ? null : cards.length),
    trickNo:11 - hand.length, lastTrick:visibleLastTrick(playedTricks.at(-1) ?? null, covered, trick),
    jokerPlayed:hasJokerBeenPlayed(observations)};
}

export function modelOutput(action) {
  if (action.type === 'bid' || action.type === 'pass') return action;
  const {type, ...choice} = action;
  return choice;
}

export function withTableStrategy(view, choose) {
  const opening = conserveOpeningJoker(withJokerStatus(view));
  const table = protectCalledJoker(conserveMightyOnTrumpAce(opening));
  const decision = choose(table);
  if (table.selfRole === 'declarer') {
    decision.action = preferSideAcePlan(table, preferTrumpLead(table, decision.action));
  } else if (table.selfRole === 'friend') {
    decision.action = coordinateFriendPlay(table, decision.action);
  }
  return decision;
}
