import {settingHandMarkup} from './setting-hands.js';
import {mighty} from './engine.js';
import {practiceReplayStep} from './practice-replay.js';
import {seatPile,handOutcome} from './score-ui.js';
import {settlements,TABLE_SCORING_VERSION,LEGACY_TABLE_SCORING_VERSION} from './table-scoring.js';
import {cardFace, cardName, escapeHtml as esc, jokerCallBadge, mightyBadge, playedCardMarkup, suitInfo, suitMark, tableHandOrder} from './table-card-face.js';

const shortCard = card => card === 'JK' ? '★ 조커' : suitInfo[card[0]][0] + card.slice(1);
const name = (record,seat) => record.names[seat] || ((seat + 1) + '번 자리');
const bidText = bid => suitInfo[bid.suit][0] + ' ' + bid.points + '점';

function cardChip(card) {
  const red = card[0] === 'H' || card[0] === 'D';
  return `<span class="review-card${red ? ' red' : card === 'JK' ? ' joker' : ''}" aria-label="${esc(cardName(card))}">${esc(shortCard(card))}</span>`;
}
function callText(call,trump) {
  if (call.kind === 'first') return '초구 프렌드';
  if (call.kind === 'none') return '노프렌드';
  return (call.card === mighty(trump) ? '마이티' : cardName(call.card)) + ' 프렌드';
}
function playText(move) {
  return [shortCard(move.card), ...(move.jokerCall ? ['조커콜'] : []),
    ...(move.suit ? [suitInfo[move.suit][1] + ' 요구'] : [])].join(' · ');
}
function stage(step) {
  const type = step.event.type;
  if (type === 'snapshot') return '기록 재개';
  if (type === 'play' || type === 'claim') return step.trickNo + '트릭';
  return ({deal:'패 나눔',bid:'경매',pass:'경매',misdeal:'딜미스',discard:'카드 교환',friend:'프렌드 지정',result:'판 결과'})[type] ?? '';
}
function eventText(step,record) {
  const {event:e} = step, player = Number.isInteger(e.seat) ? name(record,e.seat) + ' · ' : '';
  switch (e.type) {
    case 'snapshot': return '이 시점부터 확인된 기록이에요.';
    case 'deal': return e.reason === 'misdeal' ? '딜미스 후 새 패를 나눴어요.' : e.reason === 'allPass' ? '모두 패스해 새 패를 나눴어요.' : '첫 패를 나눴어요.';
    case 'bid': return player + bidText(e) + ' 공약';
    case 'pass': return player + '패스';
    case 'misdeal': return player + '딜미스 선언' + (Number.isFinite(e.points) ? ' (' + e.points + '점)' : '');
    case 'discard': return player + '세 장 묻기' + (e.contract ? ' · 최종 공약 ' + bidText(e.contract) : '');
    case 'friend': return player + callText(e, step.bid?.suit);
    case 'play': return player + playText(e);
    case 'claim': return player + '세팅 선언';
    case 'result': return '여당 ' + step.result.points + '점 · ' + step.result.target + '점 공약 ' + (step.result.won ? '성공' : '실패');
    default: return '';
  }
}

function cardList(label,cards) {
  return cards?.length ? `<div class="review-card-line"><span>${esc(label)}</span><div>${cards.map(cardChip).join('')}</div></div>` : '';
}

const isCall = e => Number.isInteger(e?.seat) && e.seat >= 0 && e.seat < 5 &&
  (e.type === 'pass' || (e.type === 'bid' && Object.hasOwn(suitInfo,e.suit) && Number.isInteger(e.points) && e.points >= 13 && e.points <= 20));
const auctionScene = step => ['deal','bid','pass','misdeal','discard'].includes(step.event.type) ||
  (step.event.type === 'snapshot' && ['bid','discard'].includes(step.phase));

// A late participant receipt may contain the public auction but no original hands.
// Show that auction before the first observed position, without copying future facts into it.
export function reviewTimeline(steps) {
  if (!Array.isArray(steps) || !steps.every(s => typeof s?.event?.type === 'string')) return [];
  return steps.flatMap((s,i) => {
    const events = s.event.type === 'snapshot' && s.dealNo !== steps[i-1]?.dealNo ? s.event.observedBids : null;
    if (!Array.isArray(events) || !events.length || !events.every(isCall)) return [s];
    let bid = null;
    return [...events.map((event,j) => {
      if (event.type === 'bid') bid = {seat:event.seat,suit:event.suit,points:event.points};
      return {seat:s.seat,phase:'bid',dealNo:s.dealNo,trickNo:1,event,turn:events[j+1]?.seat ?? null,
        bid,declarer:null,call:null,friend:null,friendKnown:false,publicFriendKnown:false,table:[],
        hands:Array(5).fill(null),counts:Array(5).fill(null),captured:[[],[],[],[],[]],kitty:null,discarded:null,
        winner:null,trickPoints:null,jokerPlayed:false,result:null};
    }),s];
  });
}

export function reviewAuctionCalls(steps,index) {
  const s=steps[index], calls=[];
  if (!s || !auctionScene(s)) return calls;
  let start=index, order=0;
  while(start>0 && steps[start-1].dealNo===s.dealNo) start--;
  for(let j=start;j<=index;j++) {
    const e=steps[j].event;
    if(isCall(e)) calls[e.seat]={...e,order:++order};
  }
  return calls;
}

function auctionBadges(step,record,calls) {
  if (!auctionScene(step)) return '';
  const e=step.event;
  const badges=Array.from({length:5},(_,offset)=>{
    const seat=(step.seat+offset)%5, call=calls[seat];
    const first=e.type==='deal' && e.firstSeat===seat;
    if (!first && !call) return '';
    const last=!first && ['bid','pass'].includes(e.type) && e.seat===seat;
    const pass=call?.type==='pass', leader=call?.type==='bid' && step.bid?.seat===seat;
    const label=first?'첫 입찰':pass?'패스':suitInfo[call.suit][1]+' '+call.points+'점';
    const value=first?'첫 입찰':pass?'패스':suitMark(call.suit)+' '+esc(call.points)+'점';
    const player=esc(name(record,seat)), order=call?.order;
    return `<div class="g-auction-call g-played-${offset}${first?' review-first-call':''}${pass?' g-call-pass':''}${leader?' g-call-leader':''}${last?' g-call-new':''}" data-bid-seat="${seat}" aria-label="${order?order+'번째 입찰 · ':''}${player} · ${esc(label)}"><strong>${value}</strong><small title="${player}">${player}</small></div>`;
  }).join('');
  return badges ? '<div class="g-auction-calls review-auction-calls" aria-label="자리별 공약과 패스">'+badges+'</div>' : '';
}

function reviewSeat(step,record,calls,offset) {
  const seat = (step.seat + offset) % 5, player = name(record,seat), mine = seat === step.seat && record.kind !== 'official-public';
  const role = step.declarer === seat ? 'declarer' : step.friendKnown && step.friend === seat ? 'friend' :
    step.phase === 'result' ? 'opposition' : '';
  const won = step.event.type === 'play' && step.winner === seat;
  const active = !Number.isInteger(step.winner) && step.turn === seat && step.phase !== 'result';
  const call = calls[seat], detail = role === 'declarer' ? '주공' : role === 'friend' ? '프렌드' : role === 'opposition' ? '야당' : '';
  const avatar = Array.from(player.trim().replace(/^AI\s+/i,''))[0] || '♠';
  const status = call ? (call.type === 'pass' ? '패스' : bidText(call)) : detail;
  const panel = `<div class="g-seat-head"><span class="g-avatar g-avatar-${seat}" aria-label="${seat + 1}번 자리">${esc(avatar)}</span><span class="g-seat-tag">
    <span class="g-seat-name" title="${esc(player)}">${esc(player)}${mine ? '<small>나</small>' : ''}</span>
    <span class="g-seat-detail">${esc([status, Number.isInteger(step.counts[seat]) ? step.counts[seat] + '장' : ''].filter(Boolean).join(' · '))}</span></span></div>`;
  // Private role knowledge and a publicly covered pile need not coincide.
  const pile = seatPile(step,seat,{covered:step.captured[seat] === null});
  return `<div class="g-seat g-seat-${offset}${won ? ' g-trick-winner' : active ? ' g-seat-active' : ''}" data-seat="${seat}" data-seat-role="${role}" role="group" aria-label="${esc(player)} 자리">${panel}${step.event.type === 'claim' || (step.event.type === 'result' && step.result?.setting?.success) ? settingHandMarkup(step.settingHands,seat,step.bid?.suit) : ''}${pile}</div>`;
}

function settingLine(line) {
  return '<section class="g-setting-line" aria-label="선언자의 남은 카드 순서"><h2>세팅 성공</h2><small class="g-setting-count">남은 ' + line.length + '트릭 보장</small><ol style="--setting-columns:' + Math.min(5,line.length) + '">' +
    line.map((m,i) => '<li><small>' + (11-line.length+i) + '트릭</small><span class="g-setting-card" role="img" aria-label="' + esc(playText(m)) + '">' + cardFace(m.card) + '</span>' +
      (m.jokerCall || m.suit ? '<small class="g-setting-note">' + esc(m.jokerCall ? '조커콜' : suitInfo[m.suit][1] + ' 요구') + '</small>' : '') + '</li>').join('') +
    '</ol></section>';
}

function reviewBoard(step,record,calls) {
  const {event:e} = step, master = step.bid && mighty(step.bid.suit);
  const badges=auctionBadges(step,record,calls);
  let center = '', trick = '';
  if (e.type === 'play' || (e.type === 'snapshot' && step.table?.length)) {
    const table = step.table;
    trick = '<div class="g-trick" aria-label="낸 순서">' + table.map(m => playedCardMarkup(m,{
      seat:step.seat,name:name(record,m.seat),master,
      called:m.jokerCall && (!step.jokerPlayed || table.some(card => card.card === 'JK')),
      freeJoker:m.card === 'JK' && !table[0].jokerCall
    })).join('') + '</div>';
  } else {
    const line = e.type === 'claim' ? e.line : e.type === 'result' ? step.result?.setting?.line : null;
    const call = e.type === 'friend' ? callText(step.call,step.bid.suit) : '';
    const summary = e.type === 'deal' && Number.isInteger(e.firstSeat) ? name(record,e.firstSeat) + '부터 입찰' :
      e.type === 'result' ? eventText(step,record) : call || (step.bid && ['bid','pass'].includes(e.type) ? bidText(step.bid) + ' · ' + name(record,step.bid.seat) : stage(step));
    const signedScore=score=> (score>0n?'+':'')+score.toLocaleString('ko-KR')+'점';
    let myScore=null;
    if(e.type==='result' && record.kind!=='official-public') {
      const saved=record.personalScore??record.settledScore;
      if(Number.isSafeInteger(saved) || (typeof saved==='string' && /^-?\d+$/.test(saved))) myScore=BigInt(saved);
      else if(step.result && step.bid && [TABLE_SCORING_VERSION,LEGACY_TABLE_SCORING_VERSION].includes(record.scoringVersion)) {
        const calculated=settlements(step.result,step.bid.suit,record.scoringVersion)[step.seat];
        if(Number.isSafeInteger(calculated))myScore=BigInt(calculated);
      }
    }
    const outcome=myScore===null?null:handOutcome(step.result,step.seat,step.bid?.suit);
    const points=outcome?'<div class="g-center-settlement" data-won="'+outcome.won+'" aria-label="내 정산 '+esc(signedScore(myScore))+'"><strong>'+
      (outcome.won?'승리':'패배')+' <b>'+esc(signedScore(myScore))+'</b></strong></div>':'';
    center = '<div class="g-table-center review-board-event">' + points + (line?.length ? settingLine(line) :
      (points?'':'<span class="g-table-symbol" aria-hidden="true">♠</span>')+'<strong>' + esc(summary) + '</strong>') + '</div>';
  }
  const seats = Array.from({length:5},(_,offset) => reviewSeat(step,record,calls,offset)).join('');
  const auctionOnly=badges && ['deal','bid','pass'].includes(e.type);
  return `<section class="g-board review-board" aria-label="복기 게임 테이블"><div class="g-felt" data-phase="${esc(step.phase)}"><div class="g-felt-line"></div>${auctionOnly?'':center}${trick}${badges}<div class="g-seats">${seats}</div></div></section>`;
}

function reviewHand(step) {
  if (!Array.isArray(step.hands[step.seat])) return '<section class="g-hand review-hand" aria-label="내 손패"><div class="g-section-heading"><h3>내 손패</h3></div><p>이 시점의 손패는 기록되지 않았어요.</p></section>';
  const trump = step.bid?.suit, master = trump && mighty(trump);
  const call = trump && !step.jokerPlayed && (trump === 'C' ? 'S3' : 'C3');
  const cards = step.hands[step.seat] ?? [], incoming = step.phase === 'discard' ? step.kitty ?? [] : [];
  const ordered = tableHandOrder(cards, step.phase, trump);
  return `<section class="g-hand review-hand" aria-label="내 손패"><div class="g-section-heading"><h3>내 손패 <span>${cards.length}장</span></h3></div><div class="g-cards">${ordered.map(c => {
    const special = c === master ? 'g-hand-mighty' : c === call ? 'g-hand-joker-call' : '';
    const badge = c === master ? mightyBadge(step.phase === 'bid') : c === call ? jokerCallBadge : '';
    const fromKitty = incoming.includes(c);
    return `<span class="g-hand-card ${special}${fromKitty ? ' g-hand-incoming' : ''}" role="img" aria-label="${esc(cardName(c) + (c === master ? ' · 마이티' : c === call ? ' · 조커콜 카드' : '') + (fromKitty ? ' · 바닥에서 받은 패' : ''))}">${cardFace(c)}${badge}${fromKitty ? '<b class="g-incoming-tag" aria-hidden="true">바닥</b>' : ''}</span>`;
  }).join('')}</div></section>`;
}

export function practiceReviewMarkup(step,record,showAll,calls = reviewAuctionCalls([step],0)) {
  const publicView = record.kind === 'official-public';
  if(publicView && step.event.type==='result' && step.result && Array.isArray(record.winnerNames)) {
    const {won,declarer,friend}=step.result;
    record={...record,names:record.names.map((anonymous,seat)=>{
      const onSide=seat===declarer||seat===friend,name=record.winnerNames[seat];
      return onSide===won && typeof name==='string' && name.trim()?name:anonymous;
    })};
  }
  const e = step.event, metric = (key,value) => `<span><small>${key}</small> ${esc(value)}</span>`;
  const contract = step.bid && metric(step.declarer == null ? '최고 공약' : '공약',bidText(step.bid) + ' · ' + name(record,step.declarer ?? step.bid.seat));
  const friend = step.call && metric('프렌드',callText(step.call,step.bid.suit) +
    (step.call.kind !== 'none' && step.friendKnown ? ' · ' + (step.friend == null ? '노프렌드' : name(record,step.friend)) : ''));
  const tags = [contract,friend].filter(Boolean).join('');
  const verdict = e.type === 'play' && Number.isInteger(step.winner)
    ? `<span class="review-winner" aria-label="트릭 승자 · ${esc(name(record,step.winner))} · ${step.trickPoints}점 획득">${esc(name(record,step.winner))} · ${step.trickPoints}점 획득</span>` : '';
  const status = `<header class="review-status review-event"><h3>${esc(eventText(step,record))}</h3>${e.assisted ? '<small>시간 초과로 AI가 선택</small>' : ''}${verdict}${tags ? '<div class="review-contract">' + tags + '</div>' : ''}</header>`;
  const extra = showAll && !publicView ? '<section class="review-other-hands review-hands"><h3>다른 자리의 손패</h3>' +
    Array.from({length:4},(_,i) => (step.seat+i+1)%5).map(seat => `<div class="review-other-hand" data-review-hand-seat="${seat}"><b>${esc(name(record,seat))}</b><span>${step.counts[seat]}장</span><div class="review-cards">${(step.hands[seat] ?? []).map(cardChip).join('')}</div></div>`).join('') + '</section>' : '';
  const observed = e.type === 'snapshot' ? (e.observedTricks ?? []).map(t =>
    '<div class="review-card-line"><span>' + esc(t.number + '트릭') + '</span><div>' +
    t.cards.map(m => '<span>' + esc(name(record,m.seat)) + ' ' + esc(playText(m)) + '</span>').join(' · ') +
    (Number.isInteger(t.winner) ? '<strong>' + esc(name(record,t.winner)) + ' 획득</strong>' : '') + '</div></div>').join('') : '';
  const bids = e.type === 'snapshot' && e.observedBids?.length ? '<div class="review-card-line"><span>공약 순서</span><div>' +
    e.observedBids.map(b => esc(name(record,b.seat) + ' ' + (b.type === 'pass' ? '패스' : bidText(b)))).join(' → ') + '</div></div>' : '';
  const details = bids + observed + (publicView ? '' : (e.type === 'misdeal' ? cardList('공개한 손패',e.hand) : '') + cardList('바닥패',step.kitty) + cardList('묻은 패',step.discarded));
  return status + reviewBoard(step,record,calls) + (publicView ? '' : reviewHand(step)) + (details ? '<section class="review-details">' + details + '</section>' : '') + extra;
}

// Create a fresh dialog on each visit so the all-hands toggle never carries over.
export function openPracticeReview(container,record,onOpen) {
  return openReview(container,record,onOpen,true);
}

export function openPersonalReview(container,record,onOpen) {
  if (record?.kind !== 'official-personal' || record.format !== 1 || record.status !== 'complete') return;
  return openReview(container,record,onOpen,false);
}

export function openPublicReview(container,record,onOpen) {
  if (record?.kind !== 'official-public' || record.format !== 1 || record.status !== 'complete') return;
  return openReview(container,record,onOpen,false);
}

function openReview(container,record,onOpen,practice) {
  if (!record?.steps?.length || container.querySelector('.g-practice-review[open]')) return;
  const personal = practice ? record.steps.map((_,i) => practiceReplayStep(record,i)) : reviewTimeline(record.steps);
  if (!personal.every(Boolean) || personal.at(-1)?.event?.type !== 'result') return;
  const last = personal.length - 1, jumps = [];
  let previous;
  personal.forEach((step,i) => {
    const label = stage(step), key = step.dealNo + '/' + label;
    if (previous !== key) jumps.push([i,label + (step.event.type === 'deal' ? ' (' + step.dealNo + '회)' : '')]);
    previous = key;
  });
  const dialog = document.createElement('dialog');
  dialog.className = 'modal g-practice-review';
  dialog.setAttribute('aria-labelledby','practice-review-title');
  dialog.innerHTML = `<header class="review-head"><div><small>${practice ? '연습 대국' : record.kind === 'official-public' ? '명예의 전당 · 공개 복기' : '정식 대국 · 내 자리 시점'}</small><h2 id="practice-review-title">이 판 복기</h2></div><button type="button" data-review-close>${practice ? '결과로' : '목록으로'}</button></header>
    <div class="review-tools"><label>장면 이동 <select data-review-jump>${jumps.map(([i,s]) => '<option value="' + i + '">' + esc(s) + '</option>').join('')}</select></label>
    ${practice ? '<label class="review-vision" title="다섯 자리의 손패와 덮인 점수 카드를 함께 봅니다."><input type="checkbox" data-review-all aria-description="선택하면 다섯 자리의 손패와 덮인 점수 카드까지 보입니다."> 모두의 패 보기</label>' : record.partial ? '<small>일부 장면만 저장된 판입니다.</small>' : ''}</div>
    <div class="review-scroll"><div class="review-body"></div></div>
    <nav class="review-nav" aria-label="복기 순서"><div class="review-progress"><output aria-live="polite" aria-atomic="true"></output><input type="range" min="0" max="${last}" step="1" value="0" aria-label="복기 위치"></div>
    <div class="review-turns"><button type="button" data-review-dir="-1">← 이전 수</button><button type="button" data-review-dir="1">다음 수 →</button></div></nav>`;
  const body = dialog.querySelector('.review-body'), range = dialog.querySelector('[type=range]');
  const jump = dialog.querySelector('[data-review-jump]'), all = dialog.querySelector('[data-review-all]');
  const output = dialog.querySelector('output'), [back,next] = dialog.querySelectorAll('[data-review-dir]');
  let index = 0;
  function draw(i) {
    index = Math.max(0,Math.min(last,i));
    const step = all?.checked ? practiceReplayStep(record,index,{showAll:true}) : personal[index];
    const label = stage(step) + ' · ' + (index+1) + ' / ' + personal.length;
    const calls = reviewAuctionCalls(personal,index);
    body.innerHTML = practiceReviewMarkup(step,record,Boolean(all?.checked),calls);
    output.textContent = label;
    const announcement = document.createElement('span');
    announcement.className = 'visually-hidden';
    announcement.textContent = ' · ' + eventText(step,record) + (Number.isInteger(step.winner) && step.event.type === 'play' ? ' · ' + name(record,step.winner) + ' 트릭 승리' : '');
    output.append(announcement);
    range.setAttribute('aria-valuetext',label);
    range.value = index;
    jump.value = jumps.findLast(([j])=>j <= index)[0];
    back.disabled = index === 0;
    next.disabled = index === last;
    dialog.querySelector('.review-scroll').scrollTop = 0;
  }
  draw(0);
  dialog.querySelector('[data-review-close]').onclick = () => dialog.close();
  dialog.addEventListener('close',() => dialog.remove(),{once:true});
  jump.onchange = () => draw(Number(jump.value));
  range.oninput = () => draw(Number(range.value));
  if (all) all.onchange = () => draw(index);
  back.onclick = () => draw(index-1);
  next.onclick = () => draw(index+1);
  dialog.addEventListener('keydown',event => {
    if (event.target.matches('input,select') || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      draw(index + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  container.append(dialog);
  dialog.showModal();
  onOpen?.(dialog);
  return dialog;
}
