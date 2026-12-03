// These faces and seat-relative placements are shared by the live table and review.
export const suitInfo = {
  S: ["♠", "스페이드"], H: ["♥", "하트"], D: ["♦", "다이아몬드"],
  C: ["♣", "클로버"], N: ["NT", "노기루다"],
};
export const rankNames = { A: "에이스", K: "킹", Q: "퀸", J: "잭" };
export const mightyBadge = (preview = false) => '<b class="g-mighty-tag" aria-hidden="true">' + (preview ? "예상 마이티" : "마이티") + '</b>';
export const jokerCallBadge = '<b class="g-joker-call-tag" aria-hidden="true">조커콜</b>';

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
export function cardName(card) {
  if (typeof card !== "string" || !/^(JK|[SHDC](10|[2-9JQKA]))$/.test(card)) throw new Error("카드 정보가 올바르지 않습니다.");
  return card === "JK" ? "조커" : suitInfo[card[0]][1] + " " + (rankNames[card.slice(1)] || card.slice(1));
}
export function suitMark(suit) {
  return `<span class="g-suit g-suit-${suit}">${suitInfo[suit][0]}</span>`;
}
export function tableHandOrder(cards, phase, trump) {
  return phase !== 'bid' && trump && trump !== 'N'
    ? [...cards.filter(card => card[0] === trump), ...cards.filter(card => card[0] !== trump)] : cards;
}
export function cardFace(card) {
  if (card === "JK") {
    return '<span class="g-card-face g-card-joker" aria-hidden="true"><span class="g-corner"><b>J</b><i>★</i></span><span class="g-joker-medallion">★</span><small>JOKER</small></span>';
  }
  const suit = card[0], rank = card.slice(1), mark = suitInfo[suit][0];
  return `<span class="g-card-face g-face-${suit}" aria-hidden="true"><span class="g-corner"><b>${rank}</b><i>${mark}</i></span><span class="g-pip">${mark}</span><i class="g-corner-bottom">${rank}</i></span>`;
}

export function playedCardMarkup(move, {seat, name, master, called, freeJoker}) {
  const offset = (move.seat - Math.max(0, seat) + 5) % 5;
  const isMighty = move.card === master;
  const label = name + " · " + cardName(move.card) + (called ? " · 조커콜" : isMighty ? " · 마이티" : "");
  const caption = move.suit ? suitMark(move.suit) + " 요구" : escapeHtml(name);
  const effect = called ? " g-joker-call-play" : isMighty ? " g-mighty-play" : freeJoker ? " g-joker-play" : "";
  const badge = called ? jokerCallBadge : isMighty ? mightyBadge() : freeJoker ? '<b class="g-joker-tag" aria-hidden="true">조커</b>' : "";
  return `<div class="g-played g-played-${offset}" data-play-seat="${move.seat}"><div class="g-on-table${effect}" role="img" aria-label="${escapeHtml(label)}">${cardFace(move.card)}${badge}</div><span class="g-play-label">${caption}</span></div>`;
}
