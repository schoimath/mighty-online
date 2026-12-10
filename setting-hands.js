import {DECK, sortHand} from './engine.js';
import {cardName, suitInfo, tableHandOrder} from './table-card-face.js';

export function validSettingHands(hands,n) {
  return Number.isInteger(n) && n>=1 && n<=10 && Array.isArray(hands) && hands.length===5 &&
    hands.every(h=>Array.isArray(h) && h.length===n && h.every(c=>DECK.includes(c))) &&
    new Set(hands.flat()).size===5*n;
}

// Independent of the regular hands field, including for a spectator at seat -1.
export function settingHandMarkup(hands,seat,trump) {
  if (!validSettingHands(hands,hands?.[0]?.length) || !Number.isInteger(seat) || seat<0 || seat>4) return '';
  const ordered=tableHandOrder(sortHand(hands[seat]),'result',trump);
  const faces=ordered.map(c=>{
    const joker=c==='JK',red=c[0]==='H'||c[0]==='D';
    return `<span class="g-remaining-card${joker?' joker':red?' red':''}" role="img" aria-label="${cardName(c)}">${joker?'★J':suitInfo[c[0]][0]+c.slice(1)}</span>`;
  });
  return `<div class="g-remaining-hand" data-setting-seat="${seat}" role="group" aria-label="세팅 당시 남은 패 ${ordered.length}장">${faces.join('')}</div>`;
}
