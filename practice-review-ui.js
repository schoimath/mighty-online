import {mighty} from './engine.js';
import {practiceReplayStep} from './practice-replay.js';

const marks = {S:'♠', H:'♥', D:'♦', C:'♣', N:'NT'};
const suits = {S:'스페이드', H:'하트', D:'다이아몬드', C:'클로버', N:'노기루다'};
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const shortCard = card => card === 'JK' ? '★ 조커' : (marks[card[0]] ?? '') + card.slice(1);
const longCard = card => card === 'JK' ? '조커' : suits[card[0]] + ' ' + card.slice(1);
const name = (record,seat) => record.names[seat] || ((seat + 1) + '번 자리');
const bidText = bid => marks[bid.suit] + ' ' + bid.points + '점';

function cardChip(card) {
  const red = card[0] === 'H' || card[0] === 'D';
  return `<span class="review-card${red ? ' red' : card === 'JK' ? ' joker' : ''}" aria-label="${esc(longCard(card))}">${esc(shortCard(card))}</span>`;
}
function callText(call,trump) {
  if (call.kind === 'first') return '초구 프렌드';
  if (call.kind === 'none') return '노프렌드';
  return (call.card === mighty(trump) ? '마이티' : longCard(call.card)) + ' 프렌드';
}
function playText(move) {
  return [shortCard(move.card), ...(move.jokerCall ? ['조커콜'] : []),
    ...(move.suit ? [suits[move.suit] + ' 요구'] : [])].join(' · ');
}
function stage(step) {
  const type = step.event.type;
  if (type === 'play' || type === 'claim') return step.trickNo + '트릭';
  return ({deal:'패 나눔',bid:'경매',pass:'경매',misdeal:'딜미스',discard:'카드 교환',friend:'프렌드 지정',result:'판 결과'})[type] ?? '';
}
function eventText(step,record) {
  const {event:e} = step, player = Number.isInteger(e.seat) ? name(record,e.seat) + ' · ' : '';
  switch (e.type) {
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

export function practiceReviewMarkup(step,record,showAll,calls = []) {
  const {event:e} = step;
  const metric = (key,value) => `<span><small>${key}</small> ${esc(value)}</span>`;
  const contract = step.bid && metric(step.declarer == null ? '최고 공약' : '공약', bidText(step.bid) + ' · ' + name(record,step.declarer ?? step.bid.seat));
  const friend = step.call && metric('프렌드',callText(step.call,step.bid.suit) +
    (step.call.kind !== 'none' && step.friendKnown ? ' · ' + (step.friend == null ? '노프렌드' : name(record,step.friend)) : ''));
  let play = '';
  if (e.type === 'play') {
    play = '<ol class="review-trick" aria-label="낸 순서">' + step.table.map(move =>
      `<li${step.winner === move.seat ? ' class="winner"' : ''}><small>${esc(name(record,move.seat))}</small>${cardChip(move.card)}${move.jokerCall || move.suit ? '<small>' + esc(move.jokerCall ? '조커콜' : suits[move.suit] + ' 요구') + '</small>' : ''}</li>`).join('') + '</ol>';
  } else if (e.type === 'misdeal') play = cardList('공개한 손패',e.hand);
  else if (e.type === 'claim' && e.line?.length) play = '<div class="review-claim"><small>선언자의 남은 카드 순서</small><ol>' + e.line.map(move => '<li>' + esc(playText(move)) + '</li>').join('') + '</ol></div>';
  const trickResult = e.type === 'play' && Number.isInteger(step.winner) ? '<p class="review-winner">트릭 승자 · ' + esc(name(record,step.winner)) + ' · ' + esc(step.trickPoints) + '점 획득</p>' : '';
  const notes = [contract,friend].filter(Boolean).join('');
  const personal = step.seat;
  const seats = Array.from({length:5},(_,offset) => {
    const seat = (personal + offset) % 5, cards = step.hands[seat];
    const badges = [seat === personal ? '나' : '',seat === step.declarer ? '주공' : step.friendKnown && seat === step.friend ? '프렌드' : ''].filter(Boolean);
    const last = calls[seat];
    const text = last && (last.type === 'pass' ? '패스' : bidText(last));
    return `<li${seat === personal ? ' class="mine"' : ''}><div class="review-seat-heading"><b>${esc(name(record,seat))}</b>${badges.map(b => '<small>' + b + '</small>').join('')}${text ? '<span class="review-latest-call">' + esc(text) + '</span>' : ''}<span class="review-count">${esc(step.counts[seat])}장</span></div>
      ${cards?.length ? '<div class="review-cards">' + cards.map(cardChip).join('') + '</div>' : ''}</li>`;
  }).join('');
  return `<div class="review-event">${notes ? '<div class="review-contract">' + notes + '</div>' : ''}
    <h3>${esc(eventText(step,record))}</h3>${e.assisted ? '<small>시간 초과로 AI가 선택</small>' : ''}${play}${trickResult}</div>
    <section class="review-hands"><h3>${showAll ? '모두의 손패' : '내가 보던 손패'}</h3>
    <ul>${seats}</ul>${cardList('바닥패',step.kitty)}${cardList('묻은 패',step.discarded)}</section>`;
}

// Create a fresh dialog on each visit so the all-hands toggle never carries over.
export function openPracticeReview(container,record,onOpen) {
  if (!record?.steps?.length || container.querySelector('.g-practice-review[open]')) return;
  const personal = record.steps.map((_,i) => practiceReplayStep(record,i));
  if (!personal.every(Boolean) || personal.at(-1).event.type !== 'result') return;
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
  dialog.innerHTML = `<header class="review-head"><div><small>연습 대국</small><h2 id="practice-review-title">이 판 복기</h2></div><button type="button" data-review-close>결과로</button></header>
    <div class="review-tools"><label>장면 이동 <select data-review-jump>${jumps.map(([i,s]) => '<option value="' + i + '">' + esc(s) + '</option>').join('')}</select></label>
    <label class="review-vision"><input type="checkbox" data-review-all> 모두의 패 보기</label></div>
    <div class="review-scroll"><div class="review-body"></div></div>
    <nav class="review-nav" aria-label="복기 순서"><div class="review-progress"><output aria-live="polite" aria-atomic="true"></output><input type="range" min="0" max="${last}" step="1" value="0" aria-label="복기 위치"></div>
    <div class="review-turns"><button type="button" data-review-dir="-1">← 이전 수</button><button type="button" data-review-dir="1">다음 수 →</button></div></nav>`;
  const body = dialog.querySelector('.review-body'), range = dialog.querySelector('[type=range]');
  const jump = dialog.querySelector('[data-review-jump]'), all = dialog.querySelector('[data-review-all]');
  const output = dialog.querySelector('output'), [back,next] = dialog.querySelectorAll('[data-review-dir]');
  let index = 0;
  function draw(i) {
    index = Math.max(0,Math.min(last,i));
    const step = all.checked ? practiceReplayStep(record,index,{showAll:true}) : personal[index];
    const label = stage(step) + ' · ' + (index+1) + ' / ' + personal.length;
    const calls = [];
    if (['deal','bid','pass','misdeal'].includes(step.event.type)) {
      for (let j = index; j >= 0 && personal[j].dealNo === step.dealNo; j--) {
        const e = personal[j].event;
        if (e.type === 'bid' || e.type === 'pass') calls[e.seat] ??= e;
      }
    }
    body.innerHTML = practiceReviewMarkup(step,record,all.checked,calls);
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
  all.onchange = () => draw(index);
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
}
