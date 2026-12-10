import {DECK} from '../../../engine.js';
import {applyAction,createGame,resolveSetting} from '../../../table-deal.js';
import {settlements} from '../../../table-scoring.js';
import {startPracticeReplay,recordPracticeTurn,practiceReplayStep} from '../../../practice-replay.js';

const validSeat=n=>Number.isInteger(n)&&n>=0&&n<5;
const reject=()=>{throw new Error('archive_unavailable');};
const publicName=(name,alternative)=>typeof name==='string'&&name.trim()&&
  !/@|[\u0000-\u001f]|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i.test(name)?
  name.trim().slice(0,32):alternative;
function restoreDeal(round,deal) {
  if (!deal || deal.dealNo!==round.dealNo || deal.firstSeat!==round.firstSeat ||
      deal.hands?.length!==5 || deal.hands.some(h=>!Array.isArray(h)||h.length!==10) ||
      !Array.isArray(deal.kitty)||deal.kitty.length!==3) reject();
  const cards=[...deal.hands.flat(),...deal.kitty];
  if(new Set(cards).size!==53||cards.some(c=>!DECK.includes(c))) reject();
  round.hands=deal.hands.map(h=>h.slice());round.kitty=deal.kitty.slice();
}
function publicStep(projected,seat) {
  const s=projected, event={...s.event};
  delete event.cards;delete event.hand;
  return {...s,seat,event,hands:[null,null,null,null,null],kitty:null,discarded:null,
    friendKnown:s.publicFriendKnown,friend:s.publicFriendKnown?s.friend:null};
}
// A completed claim can carry settingHands separately. Raw hands, kitty and burials stay masked.
// The database selects the seat from the authenticated entry. Neither the
// browser nor a viewer control can request another hand or an all-hands view.
export function replayProjection(source,{publicOnly=false,entryId=null}={}) {
  const {record:r,seat}=source??{};
  if(!validSeat(seat)||r?.format!==1||r.complete!==true||!r.result||!r.deals?.length) reject();
  const names=Array.from({length:5},(_,i)=>{
    const p=r.seats?.[i];
    // Both the immutable seat manifest and the archive must identify an AI.
    // An old or incomplete manifest must never publish an actual human name.
    if(publicOnly&&(source.humanSeats?.[i]!==false||p?.initial!=='ai'))return '플레이어 '+(i+1);
    const name=p?.initial==='ai'&&p.nickname?'AI '+p.nickname:source.names?.[i];
    if (publicOnly) return publicName(name,'AI '+(i+1));
    return typeof name==='string'&&name.length?name.slice(0,32):(i+1)+'번 자리';
  });
  const zero=()=>0, round=createGame({rules:{...r.rules,doubleMisdeal:r.rules?.doubleMisdeal===true},
    firstSeat:r.deals[0].firstSeat,random:zero});
  round.scoringVersion=r.scoring;
  restoreDeal(round,r.deals[0]);
  const practice=startPracticeReplay(round,seat,names);
  let publicFrom=publicOnly?0:Infinity;
  for(const [i,deal] of r.deals.entries()) {
    if(deal.dealNo!==round.dealNo||!Array.isArray(deal.events))reject();
    for(const e of deal.events) {
      if(!validSeat(e?.seat))reject();
      if(e.type==='substitution') {
        if(e.seat===seat)publicFrom=Math.min(publicFrom,practice.steps.length);
        continue;
      }
      if(round.phase==='result'||round.turn!==e.seat)reject();
      const old=round.dealNo;
      if(e.type==='claim')resolveSetting(round,e.seat,r.result.setting);
      else {
        if(!['bid','pass','misdeal','discard','friend','play'].includes(e.type))reject();
        const action=e.type==='misdeal'?{type:'misdeal',dealNo:old}:e;
        applyAction(round,e.seat,action,zero);
      }
      if(old!==round.dealNo)restoreDeal(round,r.deals[i+1]);
      recordPracticeTurn(practice,round,e.seat,e,e.source==='timeout');
    }
  }
  if(!round.result||['won','points','target','declarer','friend'].some(k=>round.result[k]!==r.result[k])||
    (round.result.misdealDoubles??0)!==(r.result.misdealDoubles??0)||
    round.bid.points!==r.result.contract?.points||round.bid.suit!==r.result.contract?.suit)reject();
  const actual=settlements(round.result,round.bid.suit,r.scoring);
  if(!Array.isArray(r.result.deltas)||r.result.deltas.length!==5||actual.some((v,i)=>v!==r.result.deltas[i]))reject();
  const stamp=Date.parse(source.finishedAt);
  if(!Number.isFinite(stamp))reject();
  const steps=practice.steps.map((_,i)=>{
    const step=practiceReplayStep(practice,i);
    return i>=publicFrom?publicStep(step,publicOnly?0:seat):step;
  });
  const winnerNames=publicOnly?names.map((_,i)=>{
    const sameSide=i===r.result.declarer||i===r.result.friend;
    return source.humanSeats?.[i]===true && sameSide===r.result.won?
      publicName(source.winnerNames?.[i],'플레이어 '+(i+1)):null;
  }):null;
  return {kind:publicOnly?'official-public':'official-personal',format:1,
    ...(publicOnly?{entryId,winnerNames}:{handId:source.handId}),seat:publicOnly?0:seat,names,updatedAt:stamp,revision:steps.length,
    firstSeen:stamp,status:'complete',scoringVersion:r.scoring,partial:false,steps};
}
