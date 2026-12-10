import {VERSION} from '../../../release.js';
import {roundScoringVersion, settlements} from '../../../table-scoring.js';

// Server-only. This field lives beside the round in mighty_private.hands.state.
// No game projection, playback cursor or lobby receipt ever takes this object.
function dealRecord(round) {
  return {dealNo:round.dealNo, firstSeat:round.firstSeat, hands:round.hands.map(cards => [...cards]),
    kitty:[...round.kitty], events:[]};
}

// A previous function instance can win a revision during rollout or rollback.
// Pace changes and reconnects need no card entry. Every real move or change of
// seat controller changes at least one of these monotonic per-deal coordinates.
const position = (r, bots) => [r.dealNo,r.phase,r.bidHistory.length,r.trickNo,r.trick.length,r.turn,
  bots.reduce((mask, bot, seat) => mask | (Number(bot) << seat), 0)].join('/');

export function beginGameRecord(round, bots, models) {
  return {format:1, engine:VERSION, rules:{...round.rules}, scoring:roundScoringVersion(round),
    seats:models.map((model, seat) => ({initial:bots[seat] ? 'ai' : 'human', model})),
    deals:[dealRecord(round)], position:position(round,bots), complete:false, result:null};
}

export function checkGameRecordPosition({gameRecord:record, round, bots}) {
  if (record && record.position !== position(round,bots)) record.missingActions = true;
}

export function recordSubstitution({gameRecord:record, round, bots}, seat, reason) {
  if (!record) return;
  record.deals.at(-1).events.push({type:'substitution',seat,reason});
  record.position = position(round,bots);
}

const contract = ({suit,points}) => ({suit,points});
const friend = ({kind,card}) => kind === 'card' ? {kind,card} : {kind};
const play = ({card,suit,jokerCall}) => ({card,...(suit ? {suit} : {}),...(jokerCall ? {jokerCall:true} : {})});

// Called only after the rules have accepted a move. Read its canonical fields
// from the resulting round; never persist arbitrary properties of a client action.
export function recordAcceptedMove({gameRecord:record,round,bots}, oldDealNo, seat, type, source) {
  if (!record) return; // In-flight hands from older releases cannot be replayed in full.
  const deal = record.deals.at(-1), base = {seat,source};
  if (type === 'discard' || type === 'prepare') {
    deal.events.push({...base,type:'discard',cards:[...round.discarded],contract:contract(round.bid)});
  }
  if (type === 'friend' || type === 'prepare') {
    deal.events.push({...base,type:'friend',...friend(round.call)});
  } else if (type === 'bid') {
    deal.events.push({...base,type,...contract(round.bid)});
  } else if (type === 'play') {
    const accepted = round.trick.at(-1) ?? round.lastTrick.cards.at(-1);
    deal.events.push({...base,type,...play(accepted)});
  } else if (type === 'pass' || type === 'claim' || type === 'misdeal') {
    deal.events.push({...base,type});
  }
  if (round.dealNo !== oldDealNo) record.deals.push(dealRecord(round));
  record.position = position(round,bots);
  if (round.result) {
    const {won,points,target,declarer,friend:friendSeat,setting} = round.result;
    record.result = {won,points,target,declarer,friend:friendSeat,contract:contract(round.bid),scores:[...round.scores],
      ...(round.result.misdealDoubles ? {misdealDoubles:round.result.misdealDoubles} : {}),
      deltas:settlements(round.result,round.bid.suit,record.scoring)};
    if (setting) record.result.setting = {success:setting.success, claimant:setting.claimant, remainingTricks:setting.remainingTricks,
      remainingPoints:setting.remainingPoints,line:setting.line.map(play),...(setting.teamSweep ? {teamSweep:true} : {})};
    record.complete = !record.missingActions;
    delete record.position;
  }
}
