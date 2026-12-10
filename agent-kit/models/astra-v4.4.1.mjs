// play-endgame.mjs
function searchPlayEndgameV4(ctx, options, deals, baseline, margin = 0.24, recordGain) {
  if (ctx.number !== 8 || deals.length < 4) return baseline;
  const suits5 = "SHDC", ranks3 = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
  const norm = (p) => ({
    card: p.card === "JK" ? 52 : suits5.indexOf(p.card[0]) * 13 + ranks3.indexOf(p.card.slice(1)),
    suit: p.suit ? suits5.indexOf(p.suit) : -1,
    call: p.jokerCall === true
  });
  const moves = options.map(norm), means = moves.map(() => 0);
  const caller = ctx.trump === 3 ? 1 : 40;
  const suit = (c) => Math.floor(c / 13), point = (c) => Number(c !== 52 && c % 13 >= 8);
  const power = (c, led, active) => c === ctx.mighty ? 100 : c === 52 ? active ? 90 : -1 : suit(c) === ctx.trump ? 50 + c % 13 : suit(c) === led ? 20 + c % 13 : 0;
  for (const deal of deals) {
    const hands = deal.hands.slice(0, 5);
    const masks = hands.map((h) => (1 << h.length) - 1);
    const side = hands.map((_, s) => s === ctx.declarer || s === deal.friend);
    const jokerSeat = hands.findIndex((h) => h.includes(52));
    const jokerMask = jokerSeat < 0 ? 0 : 1 << hands[jokerSeat].indexOf(52);
    const currentPoints = ctx.history.reduce((v, t) => v + (side[t.winner] ? t.points : 0), 0) + deal.hands[5].reduce((v, c) => v + point(c), 0);
    const reward = (p) => {
      const base2 = p - ctx.target + (p >= ctx.target ? 2 * (ctx.target - 13) : 0);
      return base2 * (p === 20 || p <= 10 ? 2 : 1) + p * 2e-3;
    };
    const step = (number, seat, card, request, call2, length2, led2, active2, best2, bestSeat, trickPoints3, score, a, b) => {
      if (length2 === 0) {
        active2 = (number < 10 || ctx.lastJoker) && !call2;
        led2 = card === 52 ? request : suit(card);
        best2 = -2;
        bestSeat = seat;
      } else if (led2 < 0) led2 = suit(card);
      const p = power(card, led2, active2);
      if (p > best2) {
        best2 = p;
        bestSeat = seat;
      }
      trickPoints3 += point(card);
      if (length2 === 4) {
        if (side[bestSeat]) score += trickPoints3;
        if (number === 10) return reward(score);
        return search(number + 1, bestSeat, 0, -1, true, -2, bestSeat, 0, score, false, a, b);
      }
      return search(number, (seat + 1) % 5, length2 + 1, led2, active2, best2, bestSeat, trickPoints3, score, call2, a, b);
    };
    const search = (number, seat, length2, led2, active2, best2, bestSeat, trickPoints3, score, call2, a, b) => {
      const available = masks[seat], hand = hands[seat], maximizing = side[seat];
      let follows = false;
      if (length2 && led2 >= 0) {
        for (let j = 0; j < hand.length; j++)
          if (available & 1 << j && suit(hand[j]) === led2) follows = true;
      }
      const responding = length2 > 0 && call2 && seat === jokerSeat && (available & jokerMask) !== 0;
      let value = maximizing ? -Infinity : Infinity;
      for (let j = 0; j < hand.length; j++) {
        if (!(available & 1 << j)) continue;
        const c = hand[j];
        if (responding && c !== 52 && c !== ctx.mighty) continue;
        if (!responding && follows && c !== 52 && c !== ctx.mighty && suit(c) !== led2) continue;
        const jokerLead = !length2 && c === 52 && (number < 10 || ctx.lastJoker);
        const mayCall = !length2 && c === caller && jokerSeat >= 0 && jokerSeat !== seat && (masks[jokerSeat] & jokerMask) !== 0;
        const choices = jokerLead ? 4 : mayCall ? 2 : 1;
        masks[seat] = available ^ 1 << j;
        for (let opt = 0; opt < choices; opt++) {
          const v = step(number, seat, c, jokerLead ? opt : -1, length2 ? call2 : mayCall && opt === 1, length2, led2, active2, best2, bestSeat, trickPoints3, score, a, b);
          if (maximizing) {
            if (v > value) value = v;
            if (value > a) a = value;
          } else {
            if (v < value) value = v;
            if (value < b) b = value;
          }
          if (a >= b) break;
        }
        masks[seat] = available;
        if (a >= b) break;
      }
      return value;
    };
    let led = -1, active = true, incumbent = -2, incumbentSeat = ctx.seat, gathered = 0, call = false;
    for (const [i, p] of ctx.trick.entries()) {
      if (!i) {
        call = p.call;
        active = !call;
        led = p.card === 52 ? p.suit : suit(p.card);
      } else if (led < 0) led = suit(p.card);
      const strength2 = power(p.card, led, active);
      if (strength2 > incumbent) {
        incumbent = strength2;
        incumbentSeat = p.seat;
      }
      gathered += point(p.card);
    }
    const sign = side[ctx.seat] ? 1 : -1;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i], bit = 1 << hands[ctx.seat].indexOf(m.card);
      masks[ctx.seat] ^= bit;
      means[i] += sign * step(
        8,
        ctx.seat,
        m.card,
        m.suit,
        ctx.trick.length ? call : m.call,
        ctx.trick.length,
        led,
        active,
        incumbent,
        incumbentSeat,
        gathered,
        currentPoints,
        -Infinity,
        Infinity
      );
      masks[ctx.seat] ^= bit;
    }
  }
  let best = options.indexOf(baseline);
  if (best < 0) return baseline;
  const base = best;
  for (let i = 0; i < means.length; i++) if (means[i] > means[best] + 1e-6) best = i;
  const gain = (means[best] - means[base]) / deals.length;
  if (recordGain) recordGain(gain);
  return gain > margin ? options[best] : baseline;
}

// frozen:astra-v3.mjs
var suits = ["S", "H", "D", "C"];
var ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
var mightyCard = (trump) => trump === "S" ? "DA" : "SA";
var index = Object.fromEntries(suits.flatMap((s, i) => ranks.map((r, j) => [s + r, i * 13 + j])));
var ace = 1 << 12;
var king = 1 << 11;
var queen = 1 << 10;
var length = new Uint8Array(1 << 13);
for (let mask = 1; mask < length.length; mask++) length[mask] = 1 + length[mask & mask - 1];
function shape(hand) {
  const masks = [0, 0, 0, 0];
  for (const card of hand) {
    if (card === "JK") continue;
    const n = index[card];
    masks[Math.floor(n / 13)] |= 1 << n % 13;
  }
  return masks;
}
function teamPoints(masks, joker2, trump, buried) {
  const ti = suits.indexOf(trump);
  const mi = trump === "S" ? 2 : 0;
  const mighty = Boolean(masks[mi] & ace);
  const trumps = ti < 0 ? 0 : length[masks[ti]];
  let estimate = 8.15 + 1.78 * mighty + 1.46 * joker2 + 0.72 * buried;
  if (ti >= 0) {
    const mask = masks[ti];
    estimate += 0.96 * (trumps - 2) + 1.08 * Boolean(mask & ace) + 0.73 * Boolean(mask & king) + 0.45 * Boolean(mask & queen);
    if (mask & ace && mask & king) estimate += 0.38;
  }
  for (let i = 0; i < 4; i++) {
    if (i === ti) continue;
    const mask = i === mi ? masks[i] & ~ace : masks[i];
    const top = i === mi ? king : ace;
    const size = length[mask];
    const high = Boolean(mask & top);
    const second = Boolean(mask & top >> 1);
    const third = Boolean(mask & top >> 2);
    estimate += high * 1.32 + second * (high ? 0.95 : size > 1 ? 0.54 : 0.24) + third * (high && second ? 0.72 : size >= 3 ? 0.26 : 0.08);
    if (ti >= 0 && trumps >= 3) estimate += size === 0 ? 0.52 : size === 1 ? 0.21 : 0;
    if (ti < 0 && high && second && size >= 4) estimate += 0.44 * Math.min(size - 3, 3);
  }
  return estimate;
}
function bid(observation) {
  const { hand, choices, dealNo, rules } = observation;
  const masks = shape(hand);
  const joker2 = hand.includes("JK");
  let selected, best = -Infinity;
  for (const suit of [...suits, "N"]) {
    const legal = choices.bids.find((b) => b.suit === suit);
    if (!legal) continue;
    const estimate = teamPoints(masks, joker2, suit, 0);
    const fought = observation.bidHistory?.some((b) => !b.pass && b.suit === suit && b.seat !== observation.seat);
    const pressure = legal.points - estimate + (fought ? 0.45 : 0);
    const margin = -pressure - (suit === "N" ? 0.7 : 0);
    const allowance = !observation.bid && dealNo > 1 ? Math.min(4, (dealNo - 1) * 0.45) : 0;
    const needed = rules.minBid === 13 ? -0.25 : -0.45;
    if (margin + allowance >= needed && margin > best) {
      best = margin;
      selected = legal;
    }
  }
  if (selected) return { type: "bid", ...selected };
  if (!choices.canPass && choices.bids.length) return { type: "bid", ...choices.bids[0] };
  return { type: "pass" };
}
function bestBurial(hand, masks, trump) {
  const master = mightyCard(trump);
  const candidates = hand.filter((c) => c !== "JK" && c !== master).map((card) => {
    const n = index[card];
    return { card, suit: Math.floor(n / 13), bit: 1 << n % 13, point: Number(n % 13 >= 8) };
  });
  const joker2 = hand.includes("JK");
  let best = -Infinity, cards;
  for (let i = 0; i < candidates.length - 2; i++) {
    const a = candidates[i];
    masks[a.suit] ^= a.bit;
    for (let j = i + 1; j < candidates.length - 1; j++) {
      const b = candidates[j];
      masks[b.suit] ^= b.bit;
      for (let k = j + 1; k < candidates.length; k++) {
        const c = candidates[k];
        masks[c.suit] ^= c.bit;
        const points = teamPoints(masks, joker2, trump, a.point + b.point + c.point);
        const tie = (a.bit + b.bit + c.bit) / 1e7;
        if (points - tie > best) {
          best = points - tie;
          cards = [a.card, b.card, c.card];
        }
        masks[c.suit] ^= c.bit;
      }
      masks[b.suit] ^= b.bit;
    }
    masks[a.suit] ^= a.bit;
  }
  return { cards, points: best };
}
function contractValue(mean, contract) {
  const target = contract.points;
  let sum = 0, mass = 0;
  for (let unbounded = -4; unbounded <= 28; unbounded++) {
    const points = Math.min(20, Math.max(0, unbounded));
    const weight = Math.exp(-0.5 * ((unbounded - mean) / 2.9) ** 2);
    let unit = points >= target ? points - target + 2 * (target - 13) : points - target;
    if (points === 20 || points <= 10) unit *= 2;
    if (contract.suit === "N") unit *= 2;
    sum += weight * (unit - (points < target ? 8 : 0));
    mass += weight;
  }
  return sum / mass;
}
function discard(observation) {
  const { hand, choices, bid: bid2 } = observation;
  const masks = shape(hand);
  const plans = /* @__PURE__ */ new Map();
  let selected, best = -Infinity;
  for (const contract of choices.contracts) {
    if (!plans.has(contract.suit)) plans.set(contract.suit, bestBurial(hand, masks, contract.suit));
    const plan = plans.get(contract.suit);
    const value = contractValue(plan.points - 1.8, contract) - (contract.suit === bid2.suit ? 0 : 0.7);
    if (value > best) {
      best = value;
      selected = { type: "discard", cards: plan.cards, contract };
    }
  }
  return selected;
}
function friend(observation) {
  const { choices, hand, discarded, bid: bid2 } = observation;
  const missing = (card) => !hand.includes(card) && !discarded.includes(card) && choices.friends.find((call) => call.kind === "card" && call.card === card);
  const priorities = [mightyCard(bid2.suit), "JK"];
  if (bid2.suit !== "N") priorities.push(bid2.suit + "A");
  for (const card of priorities) {
    const call = missing(card);
    if (call) return { type: "friend", ...call };
  }
  const masks = shape(hand);
  const ti = suits.indexOf(bid2.suit);
  const mi = bid2.suit === "S" ? 2 : 0;
  let cashTricks = Number(hand.includes("JK")) * 0.75 + Number(hand.includes(mightyCard(bid2.suit)));
  for (let i = 0; i < 4; i++) {
    let chain = 0;
    for (let bit = i === mi ? king : ace; bit && masks[i] & bit; bit >>= 1) chain++;
    cashTricks += ti < 0 || i === ti ? chain : Math.min(1, chain) + 0.62 * Math.max(0, chain - 1);
    if (i === ti && chain >= 3 && length[masks[i]] >= 6) cashTricks += 0.65 * (length[masks[i]] - chain);
  }
  const solo = choices.friends.find((call) => call.kind === "none");
  if (cashTricks >= 8.6 && solo) return { type: "friend", ...solo };
  let best = -Infinity, recipient;
  for (let i = 0; i < 4; i++) {
    const suit = suits[i];
    const mask = i === mi ? masks[i] & ~ace : masks[i];
    let highRank = i === mi ? 11 : 12;
    while (highRank >= 0 && !missing(suit + ranks[highRank])) highRank--;
    if (highRank < 0) continue;
    const call = missing(suit + ranks[highRank]);
    const size = length[mask];
    let fit = highRank - 8;
    if (i === ti) fit += size >= 4 ? 2 : 0.5;
    else if (size) fit += mask & (1 << highRank) - 1 ? 1.8 + 1 / size : 0.5;
    if (fit > best) {
      best = fit;
      recipient = call;
    }
  }
  return { type: "friend", ...recipient || solo };
}
function chooseContract(observation) {
  if (observation.phase === "bid") return bid(observation);
  if (observation.phase === "discard") return discard(observation);
  if (observation.phase === "friend") return friend(observation);
  throw new Error("A contract decision needs a bid, discard or friend turn.");
}
var SUITS = ["S", "H", "D", "C"];
var RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
var joker = 52;
var suitOf = (card) => Math.floor(card / 13);
var rankOf = (card) => card % 13;
var pointOf = (card) => Number(card !== joker && rankOf(card) >= 8);
var suitIndex = (suit) => SUITS.indexOf(suit);
var cardIndex = (card) => card === "JK" ? joker : 13 * suitIndex(card[0]) + RANKS.indexOf(card.slice(1));
var encodePlay = ({ card, seat, suit, jokerCall }) => ({ card: cardIndex(card), seat, suit: suitIndex(suit), call: jokerCall === true });
function ledSuit(trick) {
  if (!trick.length) return -1;
  const lead = trick[0];
  if (lead.card !== joker) return suitOf(lead.card);
  return lead.suit >= 0 ? lead.suit : trick.length > 1 ? suitOf(trick[1].card) : -1;
}
function strength(ctx, card, suit, activeJoker2) {
  if (card === ctx.mighty) return 100;
  if (card === joker) return activeJoker2 ? 90 : -1;
  if (suitOf(card) === ctx.trump) return 50 + rankOf(card);
  return suitOf(card) === suit ? 20 + rankOf(card) : 0;
}
function activeJoker(ctx, trick, number = ctx.number) {
  return number > 1 && (number < 10 || ctx.lastJoker) && !trick[0]?.call;
}
function winner(ctx, trick, number = ctx.number) {
  const suit = ledSuit(trick), active = activeJoker(ctx, trick, number);
  let best = trick[0];
  for (let i = 1; i < trick.length; i++) {
    if (strength(ctx, trick[i].card, suit, active) > strength(ctx, best.card, suit, active)) best = trick[i];
  }
  return best;
}
function followers(ctx, hand, trick) {
  if (trick[0].call && hand.includes(joker)) return hand.filter((c) => c === joker || c === ctx.mighty);
  const suit = ledSuit(trick);
  if (suit < 0 || !hand.some((c) => suitOf(c) === suit)) return hand;
  return hand.filter((c) => c === joker || c === ctx.mighty || suitOf(c) === suit);
}
function prepare(v) {
  const trump = suitIndex(v.bid.suit), mighty = trump === 0 ? 38 : 12;
  const hand = v.hand.map(cardIndex), handSet = new Set(hand);
  const trick = v.trick.map(encodePlay), discarded = v.discarded.map(cardIndex);
  const history = (v.playedTricks ?? []).map((t) => ({ ...t, cards: t.cards.map(encodePlay) }));
  const exposed = /* @__PURE__ */ new Set([...hand, ...discarded]);
  const voids = Array.from({ length: 5 }, () => /* @__PURE__ */ new Set());
  const noJoker = /* @__PURE__ */ new Set();
  for (const cards of [...history.map((t) => t.cards), trick]) {
    const prefix = [];
    for (const play of cards) {
      exposed.add(play.card);
      const suit = ledSuit(prefix);
      if (prefix.length && play.card !== joker && play.card !== mighty) {
        if (suit >= 0 && suitOf(play.card) !== suit) voids[play.seat].add(suit);
        if (prefix[0].call) noJoker.add(play.seat);
      }
      prefix.push(play);
    }
  }
  const unknown = Array.from({ length: 53 }, (_, i) => i).filter((c) => !exposed.has(c));
  const called = v.call?.kind === "card" ? cardIndex(v.call.card) : -1;
  const first = history[0]?.cards[0] ?? trick[0];
  const capacities = v.counts.map((n, i) => i === v.seat ? 0 : n);
  capacities.push(v.seat === v.declarer ? 0 : 3);
  const bids = v.bidHistory.filter((b) => !b.pass).map((b) => ({ suit: suitIndex(b.suit), seat: b.seat }));
  const rows = unknown.map((card) => {
    const suit = suitOf(card), owners = [];
    for (let seat = 0; seat < 6; seat++) {
      if (!capacities[seat]) continue;
      if (seat !== 5 && (voids[seat].has(suit) || card === joker && noJoker.has(seat))) continue;
      if (first?.seat === seat && suitOf(first.card) === trump && suit !== trump) continue;
      let weight = 1;
      if (seat === 5) {
        weight = card === mighty || card === joker ? 0.015 : suit === trump ? 0.23 : rankOf(card) >= 11 ? 0.55 : pointOf(card) ? 1.65 : 1.1;
      } else {
        if (seat === v.declarer && suit === trump) weight *= 1.65;
        if (bids.some((b) => b.seat === seat && b.suit === suit)) weight *= 1.3;
      }
      if (card === called && (seat === v.declarer || seat === 5)) weight *= 0.035;
      owners.push({ seat, weight });
    }
    return { card, owners };
  });
  return {
    trump,
    mighty,
    called,
    hand,
    handSet,
    trick,
    history,
    discarded,
    unknown,
    rows,
    capacities,
    seat: v.seat,
    declarer: v.declarer,
    role: v.selfRole,
    knownFriend: v.friendKnown,
    friend: v.friend,
    firstFriend: v.call?.kind === "first",
    number: v.trickNo,
    target: v.bid.points,
    lastJoker: v.rules.allowLastJoker
  };
}
function generator(seed) {
  let state = seed >>> 0 || 2182788413;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}
function sampleDeals(ctx, seed, count) {
  const deals = [], random = generator(seed);
  if (ctx.rows.length !== ctx.capacities.reduce((a, b) => a + b, 0)) return deals;
  for (let attempt = 0; deals.length < count && attempt < count * 4; attempt++) {
    const spaces = [...ctx.capacities], hands = Array.from({ length: 6 }, () => []);
    hands[ctx.seat] = ctx.hand;
    if (ctx.seat === ctx.declarer) hands[5] = ctx.discarded;
    const order = ctx.rows.map((row) => ({ ...row, tie: random() })).sort((a, b) => a.owners.length - b.owners.length || a.tie - b.tie);
    let complete = true;
    for (const { card, owners } of order) {
      const total = owners.reduce((sum, entry) => sum + spaces[entry.seat] * entry.weight, 0);
      if (!total) {
        complete = false;
        break;
      }
      let pick = random() * total;
      const { seat } = owners.find((entry) => (pick -= spaces[entry.seat] * entry.weight) < 0) ?? owners.findLast((entry) => spaces[entry.seat] > 0);
      hands[seat].push(card);
      spaces[seat]--;
    }
    if (!complete) continue;
    let friend2 = ctx.friend;
    if (!ctx.knownFriend) {
      friend2 = ctx.role === "friend" ? ctx.seat : hands.findIndex((h) => h.includes(ctx.called));
      if (friend2 === 5 || friend2 === ctx.declarer || friend2 < 0) friend2 = null;
    }
    deals.push({ hands, friend: friend2 });
  }
  return deals;
}
var attack = (ctx, seat, friend2) => seat === ctx.declarer || seat === friend2;
var trickPoints = (trick) => trick.reduce((n, p) => n + pointOf(p.card), 0);
function allyChance(ctx, seat, other, friend2, trick) {
  if (seat === other) return 1;
  const revealed = ctx.knownFriend || trick.some((p) => p.card === ctx.called);
  if (revealed || seat === friend2) return Number(attack(ctx, seat, friend2) === attack(ctx, other, friend2));
  if (seat === ctx.declarer) return friend2 === null && ctx.called < 0 ? 0 : 0.25;
  if (other === ctx.declarer) return 0;
  return ctx.firstFriend && ctx.number === 1 ? 0.45 : 0.73;
}
function followerMove(ctx, hand, trick, seat, friend2) {
  const legal = followers(ctx, hand, trick);
  if (legal.length === 1) return legal[0];
  const current = winner(ctx, trick), suit = ledSuit(trick), active = activeJoker(ctx, trick);
  const ally = allyChance(ctx, seat, current.seat, friend2, trick);
  const last = trick.length === 4, points = trickPoints(trick);
  let choice = legal[0], best = -Infinity;
  for (const card of legal) {
    const effectiveSuit = suit >= 0 ? suit : suitOf(card);
    const power = strength(ctx, card, effectiveSuit, active);
    const winning = power > strength(ctx, current.card, effectiveSuit, active);
    const followStrength = winning ? Math.min(1, power / 34) : 0;
    const winningValue = 1.5 + points * 0.78 + (last ? 0.45 : 0) + 0.3 * followStrength;
    const team = winning ? 1 : ally;
    let value = (winning ? (1 - ally * 1.55) * winningValue : 0) + pointOf(card) * (team * 1.65 - 0.83);
    if (card === ctx.mighty) value -= 3 + 0.17 * (10 - ctx.number);
    else if (card === joker) value -= active ? 1.65 + 0.14 * (10 - ctx.number) : ctx.number === 1 ? 5 : 0;
    else value -= 0.045 * rankOf(card) + (suitOf(card) === ctx.trump ? 0.72 : 0);
    if (ctx.firstFriend && !ctx.knownFriend && winning && seat !== ctx.declarer) value += 1.2;
    if (value > best) {
      best = value;
      choice = card;
    }
  }
  return choice;
}
function endgame(ctx, deal, initial, card) {
  const { hands, friend: friend2 } = deal;
  const prior = ctx.history.reduce((total, t) => total + (attack(ctx, t.winner, friend2) ? t.points : 0), 0) + hands[5].reduce((total, c) => total + pointOf(c), 0);
  const removed = new Array(5).fill(-1);
  removed[ctx.seat] = card;
  const search = () => {
    if (initial.length === 5) {
      const won = winner(ctx, initial).seat;
      let total = prior + (attack(ctx, won, friend2) ? trickPoints(initial) : 0);
      if (ctx.number === 9) {
        const final = [];
        for (let i = 0; i < 5; i++) {
          const seat2 = (won + i) % 5;
          const lastCard = hands[seat2].find((c) => c !== removed[seat2]);
          if (lastCard === void 0) return 0;
          final.push({ seat: seat2, card: lastCard, suit: -1, call: false });
        }
        const lead = final[0], attackLeads = attack(ctx, lead.seat, friend2);
        let wonByAttack = attack(ctx, winner(ctx, final, 10).seat, friend2);
        if (ctx.lastJoker && lead.card === joker) {
          for (let suit = 0; suit < 4; suit++) {
            lead.suit = suit;
            wonByAttack = attack(ctx, winner(ctx, final, 10).seat, friend2);
            if (wonByAttack === attackLeads) break;
          }
        } else if (ctx.lastJoker && lead.card === (ctx.trump === 3 ? 1 : 40) && wonByAttack !== attackLeads) {
          lead.call = true;
          wonByAttack = attack(ctx, winner(ctx, final, 10).seat, friend2);
        }
        if (wonByAttack) total += trickPoints(final);
      }
      const made = total >= ctx.target;
      const unit = (total - ctx.target + (made ? 2 * (ctx.target - 13) : 0)) * (total === 20 || total <= 10 ? 2 : 1);
      return unit + total * 5e-3;
    }
    const seat = (initial.at(-1).seat + 1) % 5;
    const maximize = attack(ctx, seat, friend2);
    let best = maximize ? -Infinity : Infinity;
    for (const next of followers(ctx, hands[seat], initial)) {
      removed[seat] = next;
      initial.push({ seat, card: next, suit: -1, call: false });
      const value = search();
      initial.pop();
      best = maximize ? Math.max(best, value) : Math.min(best, value);
    }
    removed[seat] = -1;
    return best;
  };
  return (attack(ctx, ctx.seat, friend2) ? 1 : -1) * search();
}
function finishTrick(ctx, deal, trick) {
  while (trick.length < 5) {
    const seat = (trick.at(-1).seat + 1) % 5;
    const card = followerMove(ctx, deal.hands[seat], trick, seat, deal.friend);
    trick.push({ card, seat, suit: -1, call: false });
  }
  const won = winner(ctx, trick).seat;
  const first = ctx.firstFriend && !ctx.knownFriend && ctx.number === 1;
  const friend2 = first ? won : deal.friend;
  const ours = attack(ctx, ctx.seat, friend2) === attack(ctx, won, friend2);
  const points = trickPoints(trick);
  let value = (ours ? 1 : -1) * (points + 0.8);
  if (won === ctx.seat) value += 0.16;
  if (first && ctx.seat !== ctx.declarer && won === ctx.seat) value += 1.8;
  for (let i = ctx.trick.length + 1; i < trick.length; i++) {
    const { card, seat } = trick[i];
    const cost = card === ctx.mighty ? 1.55 : card === joker ? 1.35 : suitOf(card) === ctx.trump ? 0.3 : 0;
    value += (attack(ctx, seat, friend2) === attack(ctx, ctx.seat, friend2) ? -1 : 1) * cost;
  }
  return value;
}
function strategicValue(ctx, move) {
  const { card, call } = move, suit = suitOf(card), leading = !ctx.trick.length;
  const sameSuit = ctx.hand.filter((c) => suitOf(c) === suit && c !== ctx.mighty);
  const remaining = ctx.unknown.filter((c) => c !== ctx.mighty && suitOf(c) === suit);
  const higher = remaining.filter((c) => c > card).length;
  const trump = suit === ctx.trump;
  const attackRole = ctx.role === "declarer" || ctx.role === "friend";
  const trumps = ctx.hand.filter((c) => suitOf(c) === ctx.trump).length;
  const active = activeJoker(ctx, [...ctx.trick, move]);
  const holdingTime = Math.min(1, (10 - ctx.number) / 4);
  let value = 0;
  if (card === ctx.mighty) value -= 2.7 + 0.65 * holdingTime;
  else if (card === joker) {
    value -= active ? 1.7 + 0.65 * holdingTime : ctx.number === 1 ? 8 : 0;
    if (leading && ctx.number === 9 && !ctx.lastJoker) value += 1.6;
    if (leading && move.suit === ctx.trump && attackRole && trumps >= 3) value += 0.75;
  } else {
    value -= 0.033 * rankOf(card) + (trump ? 0.65 : 0);
    if (higher === 0 && remaining.length) value -= trump ? 0.75 : 0.58;
    if (!trump && sameSuit.length === 1 && trumps > 0 && higher > 0) value += 0.34;
    if (leading) {
      if (higher === 0) value += 0.64;
      if (trump && remaining.length > 0 && attackRole && trumps >= 3) {
        value += 1.15 + 0.3 * Math.min(3, trumps - 3) + (higher === 0 ? 0.82 : 0);
      }
      if (trump && !remaining.length) value -= 0.8;
      if (ctx.role === "declarer" && !ctx.knownFriend && ctx.called >= 0 && ctx.called !== ctx.mighty && ctx.called !== joker && suit === suitOf(ctx.called) && ctx.called > card) value += 0.84;
      if (ctx.role === "friend" && !ctx.knownFriend && card === ctx.called && card !== ctx.mighty) value += 0.35;
    }
  }
  if (call) {
    if (ctx.handSet.has(joker) || !ctx.unknown.includes(joker)) value -= 0.5;
    else if (!ctx.knownFriend && ctx.called === joker && attackRole) value -= 12;
    else value += attackRole ? 0.8 : 0.42;
  }
  if (!leading) {
    const best = winner(ctx, ctx.trick);
    const partner = ctx.role === "friend" && best.seat === ctx.declarer || ctx.knownFriend && attack(ctx, ctx.seat, ctx.friend) === attack(ctx, best.seat, ctx.friend);
    if (partner && (card === ctx.mighty || card === joker) && best.card !== joker) {
      const unbeatableOrdinary = best.card !== ctx.mighty && suitOf(best.card) === ctx.trump && !ctx.unknown.some((c) => suitOf(c) === ctx.trump && c > best.card);
      if (best.card === ctx.mighty || unbeatableOrdinary && trickPoints(ctx.trick) < 3) value -= 5;
    }
  }
  return value;
}
function choosePlay(observation, seed = 0) {
  const options = observation.choices.plays;
  if (options.length === 1) return { type: "play", ...options[0] };
  const ctx = prepare(observation);
  const exact = ctx.number >= 9;
  const deals = sampleDeals(ctx, seed, exact ? 20 : 14);
  let best = -Infinity, choice = options[0];
  for (const option of options) {
    const move = { ...encodePlay(option), seat: ctx.seat };
    const prior = strategicValue(ctx, move);
    let value = 0;
    for (const deal of deals) {
      const trick = [...ctx.trick, move];
      value += exact ? endgame(ctx, deal, trick, move.card) : finishTrick(ctx, deal, trick);
    }
    const score = deals.length ? value / deals.length + prior * (exact ? 1e-4 : 1) : prior;
    if (score > best) {
      best = score;
      choice = option;
    }
  }
  return { type: "play", ...choice };
}
function auctionFeatures(hand, suit, target) {
  const mighty = suit === "S" ? "DA" : "SA";
  const noTrump = suit === "N";
  const trumps = hand.filter((card) => card[0] === suit);
  const sides = ["S", "H", "D", "C"].filter((side) => side !== suit);
  const sideCounts = sides.map((side) => hand.filter((card) => card[0] === side && card !== mighty).length);
  const has = (card) => Number(hand.includes(card));
  const aces = sides.filter((side) => side + "A" !== mighty && has(side + "A")).length;
  const kings = sides.filter((side) => has(side + "K") && (has(side + "A") || side + "A" === mighty)).length;
  return [
    1,
    (target - 16) / 3,
    has(mighty),
    has("JK"),
    Number(noTrump),
    trumps.length / 5,
    has(suit + "A"),
    has(suit + "K"),
    has(suit + "Q"),
    aces / 2,
    kings,
    sideCounts.filter((n) => n < 2).length / 2,
    hand.filter((card) => card !== "JK" && /(?:10|J|Q|K|A)$/.test(card)).length / 5,
    Number(noTrump) * (has(mighty) + has("JK") + aces)
  ];
}
function successProbability(features, weights3) {
  const logOdds = features.reduce((sum, feature, i) => sum + feature * weights3[i], 0);
  return 1 / (1 + Math.exp(-logOdds));
}
var weights = [-2.83581569, -1.67335227, 0.26610203, 0.16935162, -0.57372315, 0.214234, 0.7444174, 0.52036176, 0.36390433, 0.4546945, 0.30809545, 0.49410938, -0.01000132, 0.13455497];
function calibratedBid(view, proposal) {
  if (!view.bid && view.dealNo > 1) return proposal;
  const probability = (bid2) => successProbability(auctionFeatures(view.hand, bid2.suit, bid2.points), weights);
  if (proposal.type === "bid") {
    if (view.choices.canPass && probability(proposal) < 0.3) return { type: "pass" };
    return proposal;
  }
  let best, bestMargin = 0;
  for (const suit of ["S", "H", "D", "C", "N"]) {
    const cheapest = view.choices.bids.reduce((lowest, bid2) => bid2.suit === suit && (!lowest || bid2.points < lowest.points) ? bid2 : lowest, null);
    if (!cheapest) continue;
    const margin = probability(cheapest) - (suit === "N" ? 0.88 : 0.79);
    if (margin > bestMargin) {
      best = cheapest;
      bestMargin = margin;
    }
  }
  return best ? { type: "bid", ...best } : proposal;
}
var agent_default = {
  apiVersion: 1,
  id: "astra_62_v1",
  label: "아스트라 6.2",
  description: "공약 성공률을 학습하고, 공개된 카드와 역할을 바탕으로 트릭을 판단합니다.",
  decide({ observation, seed }) {
    if (observation.phase === "play") return choosePlay(observation, seed);
    const proposal = chooseContract(observation, seed);
    const rules = observation.rules;
    if (observation.phase === "bid" && rules.allowFirstFriend && !rules.allowFirstJokerCall && !rules.allowLastJoker) {
      return calibratedBid(observation, proposal);
    }
    return proposal;
  }
};
var suits2 = ["S", "H", "D", "C"];
var ranks2 = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
function retainedFeatures(hand, buried, strain, history, seat, rules) {
  const mightySuit = strain === "S" ? "D" : "S";
  const mighty = mightySuit + "A";
  const kept = new Set(hand);
  const gone = new Set(buried);
  const count = (xs, test) => xs.reduce((n, x) => n + Number(test(x)), 0);
  const point = (card) => card !== "JK" && ranks2.indexOf(card.slice(1)) >= 8;
  const feature = [
    Number(kept.has(mighty)),
    Number(kept.has("JK")),
    Number(kept.has("JK") && kept.has(mighty)),
    count(buried, point) / 3,
    count(hand, point) / 6
  ];
  let sideAces = 0, sideSecond = 0, sideThird = 0, sideWinners = 0, sideSequences = 0;
  let short = 0, voids = 0, maximum = 0, establishedLength = 0;
  for (const suit of suits2) {
    const order = ranks2.slice().reverse().map((rank) => suit + rank).filter((card) => card !== mighty && !gone.has(card));
    const length2 = count(order, (card) => kept.has(card));
    let chain = 0;
    while (chain < order.length && kept.has(order[chain])) chain++;
    if (suit === strain) {
      feature.push(
        length2 / 5,
        Number(kept.has(order[0])),
        Number(kept.has(order[1])),
        Number(kept.has(order[2])),
        chain / 3,
        Math.max(0, length2 - 4) / 3
      );
      continue;
    }
    sideAces += Number(kept.has(order[0]));
    sideSecond += Number(kept.has(order[1]));
    sideThird += Number(kept.has(order[2]));
    sideWinners += chain;
    sideSequences += Number(chain >= 2);
    short += Number(length2 === 1);
    voids += Number(length2 === 0);
    maximum = Math.max(maximum, length2);
    establishedLength += chain >= 2 ? Math.max(0, length2 - 3) : 0;
  }
  const hostile = history.filter((b) => !b.pass && b.seat !== seat);
  return [
    ...feature,
    sideAces / 3,
    sideSecond / 3,
    sideThird / 3,
    sideWinners / 4,
    sideSequences / 2,
    short / 2,
    voids / 2,
    maximum / 5,
    establishedLength / 3,
    Number(hostile.some((b) => b.suit === strain)),
    Math.min(3, new Set(hostile.map((b) => b.seat)).size) / 3,
    Number(rules.allowLastJoker && kept.has("JK")),
    Number(rules.allowFirstJokerCall && !kept.has("JK"))
  ];
}
var contract_weights_default = { "T": [10.141207, 10.161173, 10.181267, 10.201455, 10.2217, 4.314868, 2.106055, 0.996835, -0.184233, -1.084569, -1.776999, -2.518275, -3.22751, -3.911714, -4.590682, -5.298113, -5.850453, -6.576068, -7.355809, -7.61854, 0.591269, 0.967672, 0.381375, 0.470833, 1.232082, 0.954773, 0.313627, 0.417763, 0.284519, 0.206858, 1.139263, 0.863409, 0.159333, 0.068908, 0.647568, 0.189133, 0.486762, 1.055978, -0.586061, -0.119307, 0.125766, 0.250152, 0.024528, -0.02282, -0.057421, 0.101959, -0.071604, -0.276515, -0.035944, -1672e-6, 699e-6, -0.119718, -0.0731, -0.08006, 0.076976, -0.026442, 0.070558, 0.049668, 0.075372, 0.1089, 0.018401, 0.202601, 0.110517, 0.130628, 0.139007, 0.079199, -0.010402, -0.063519], "N": [9.771396, 9.783594, 9.795659, 9.807586, 2.831207, 1.29959, 0.605141, -0.457069, -1.303653, -2.060576, -2.90198, -3.627009, -4.325662, -4.968192, -5.587242, -6.12319, -6.77727, -7.476562, -8.152695, -8.354632, 1.323921, 0.951479, -0.101357, 0.759475, 1.445003, 1.186744, 0.654137, 0.276266, 0.640681, 0.146866, 0.175617, 0.455202, 0.36253, 0.112982, 0, 0.609803, -0.016706, -0.055328, 0.012569, -0.0491, 0.044896, -0.325046, 5417e-6, -0.057406, 0.02621, 0.046644, 0.085502, 0.125947, 0.139623, 0.145838, 0.184629, 0.261333, 0, 0.119905, 0.06561, -1728e-6] };
function baselineContract(R, observations, situation) {
  const view = { ...observations, phase: situation, rules: R };
  const action = agent_default.decide({ observation: view });
  if (situation === "bid") return action;
  if (situation === "discard") return { cards: action.cards, contract: action.contract };
  return observations.choices.friends.find((call) => call.kind === action.kind && call.card === action.card);
}
function planForStrain(R, observations, contract) {
  const view = { ...observations, phase: "discard", rules: R, choices: { contracts: [contract] } };
  return chooseContract(view).cards;
}
function scoreDistribution(features, noTrump) {
  const w = contract_weights_default[noTrump ? "N" : "T"];
  let middle = 0, tail = 0;
  for (let i = 0; i < features.length; i++) {
    middle += w[20 + i] * features[i];
    tail += w[20 + features.length + i] * features[i];
  }
  const mass = [];
  let previous = 1;
  for (let k = 0; k < 20; k++) {
    const p = Math.min(previous, 1 / (1 + Math.exp(-w[k] - middle - tail * ((k - 13) / 7))));
    mass.push(previous - p);
    previous = p;
  }
  mass.push(previous);
  return mass;
}
function expectedUnit(mass, contract) {
  let mean = 0;
  for (let points = 0; points <= 20; points++) {
    const base = points - contract.points + (points >= contract.points ? 2 * (contract.points - 13) : 0);
    mean += mass[points] * base * (points === 20 || points <= 10 ? 2 : 1);
  }
  return mean * (contract.suit === "N" ? 2 : 1);
}
function learnedDiscard(R, observations, changeCost = 1, onlyCurrent = false) {
  const plans = /* @__PURE__ */ new Map();
  let best = -Infinity, selected;
  for (const contract of observations.choices.contracts) {
    if (onlyCurrent && contract.suit !== observations.bid.suit) continue;
    let plan = plans.get(contract.suit);
    if (!plan) {
      const cards = planForStrain(R, observations, contract);
      const hand = observations.hand.filter((card) => !cards.includes(card));
      const features = retainedFeatures(hand, cards, contract.suit, observations.bidHistory, observations.seat, R);
      plan = { cards, distribution: scoreDistribution(features, contract.suit === "N") };
      plans.set(contract.suit, plan);
    }
    const value = expectedUnit(plan.distribution, contract) - (contract.suit === observations.bid.suit ? 0 : changeCost);
    if (value > best) {
      selected = { contract, cards: plan.cards };
      best = value;
    }
  }
  return selected;
}
function selectContractAction(R, observations, situation) {
  if (situation === "discard" && R.scoringVersion === "contract-reward-13-v3") return burialRank43(R, observations, learnedDiscard(R, observations));
  return baselineContract(R, observations, situation);
}
var attack2 = (ctx, seat, friend2) => seat === ctx.declarer || seat === friend2;
var trickPoints2 = (trick) => trick.reduce((n, p) => n + pointOf(p.card), 0);
function allyChance2(ctx, seat, other, friend2, trick) {
  if (seat === other) return 1;
  const revealed = ctx.knownFriend || trick.some((p) => p.card === ctx.called);
  if (revealed || seat === friend2) return Number(attack2(ctx, seat, friend2) === attack2(ctx, other, friend2));
  if (seat === ctx.declarer) return friend2 === null && ctx.called < 0 ? 0 : 0.25;
  if (other === ctx.declarer) return 0;
  return ctx.firstFriend && ctx.number === 1 ? 0.45 : 0.73;
}
function followerMove2(ctx, hand, trick, seat, friend2) {
  const legal = followers(ctx, hand, trick);
  if (legal.length === 1) return legal[0];
  const current = winner(ctx, trick), suit = ledSuit(trick), active = activeJoker(ctx, trick);
  const ally = allyChance2(ctx, seat, current.seat, friend2, trick);
  const last = trick.length === 4, points = trickPoints2(trick);
  let choice = legal[0], best = -Infinity;
  for (const card of legal) {
    const effectiveSuit = suit >= 0 ? suit : suitOf(card);
    const power = strength(ctx, card, effectiveSuit, active);
    const winning = power > strength(ctx, current.card, effectiveSuit, active);
    const followStrength = winning ? Math.min(1, power / 34) : 0;
    const winningValue = 1.5 + points * 0.78 + (last ? 0.45 : 0) + 0.3 * followStrength;
    const team = winning ? 1 : ally;
    let value = (winning ? (1 - ally * 1.55) * winningValue : 0) + pointOf(card) * (team * 1.65 - 0.83);
    if (card === ctx.mighty) value -= 3 + 0.17 * (10 - ctx.number);
    else if (card === joker) value -= active ? 1.65 + 0.14 * (10 - ctx.number) : ctx.number === 1 ? 5 : 0;
    else value -= 0.045 * rankOf(card) + (suitOf(card) === ctx.trump ? 0.72 : 0);
    if (ctx.firstFriend && !ctx.knownFriend && winning && seat !== ctx.declarer) value += 1.2;
    if (value > best) {
      best = value;
      choice = card;
    }
  }
  return choice;
}
function endgame2(ctx, deal, initial, card) {
  const { hands, friend: friend2 } = deal;
  const prior = ctx.history.reduce((total, t) => total + (attack2(ctx, t.winner, friend2) ? t.points : 0), 0) + hands[5].reduce((total, c) => total + pointOf(c), 0);
  const removed = new Array(5).fill(-1);
  removed[ctx.seat] = card;
  const search = () => {
    if (initial.length === 5) {
      const won = winner(ctx, initial).seat;
      let total = prior + (attack2(ctx, won, friend2) ? trickPoints2(initial) : 0);
      if (ctx.number === 9) {
        const final = [];
        for (let i = 0; i < 5; i++) {
          const seat2 = (won + i) % 5;
          const lastCard = hands[seat2].find((c) => c !== removed[seat2]);
          if (lastCard === void 0) return 0;
          final.push({ seat: seat2, card: lastCard, suit: -1, call: false });
        }
        const lead = final[0], attackLeads = attack2(ctx, lead.seat, friend2);
        let wonByAttack = attack2(ctx, winner(ctx, final, 10).seat, friend2);
        if (ctx.lastJoker && lead.card === joker) {
          for (let suit = 0; suit < 4; suit++) {
            lead.suit = suit;
            wonByAttack = attack2(ctx, winner(ctx, final, 10).seat, friend2);
            if (wonByAttack === attackLeads) break;
          }
        } else if (ctx.lastJoker && lead.card === (ctx.trump === 3 ? 1 : 40) && wonByAttack !== attackLeads) {
          lead.call = true;
          wonByAttack = attack2(ctx, winner(ctx, final, 10).seat, friend2);
        }
        if (wonByAttack) total += trickPoints2(final);
      }
      const made = total >= ctx.target;
      const unit = (total - ctx.target + (made ? 2 * (ctx.target - 13) : 0)) * (total === 20 || total <= 10 ? 2 : 1);
      return unit + total * 5e-3;
    }
    const seat = (initial.at(-1).seat + 1) % 5;
    const maximize = attack2(ctx, seat, friend2);
    let best = maximize ? -Infinity : Infinity;
    for (const next of followers(ctx, hands[seat], initial)) {
      removed[seat] = next;
      initial.push({ seat, card: next, suit: -1, call: false });
      const value = search();
      initial.pop();
      best = maximize ? Math.max(best, value) : Math.min(best, value);
    }
    removed[seat] = -1;
    return best;
  };
  return (attack2(ctx, ctx.seat, friend2) ? 1 : -1) * search();
}
function finishTrick2(ctx, deal, trick) {
  while (trick.length < 5) {
    const seat = (trick.at(-1).seat + 1) % 5;
    const card = followerMove2(ctx, deal.hands[seat], trick, seat, deal.friend);
    trick.push({ card, seat, suit: -1, call: false });
  }
  const won = winner(ctx, trick).seat;
  const first = ctx.firstFriend && !ctx.knownFriend && ctx.number === 1;
  const friend2 = first ? won : deal.friend;
  const ours = attack2(ctx, ctx.seat, friend2) === attack2(ctx, won, friend2);
  const points = trickPoints2(trick);
  let value = (ours ? 1 : -1) * (points + 0.8);
  if (won === ctx.seat) value += 0.16;
  if (first && ctx.seat !== ctx.declarer && won === ctx.seat) value += 1.8;
  for (let i = ctx.trick.length + 1; i < trick.length; i++) {
    const { card, seat } = trick[i];
    const cost = card === ctx.mighty ? 1.55 : card === joker ? 1.35 : suitOf(card) === ctx.trump ? 0.3 : 0;
    value += (attack2(ctx, seat, friend2) === attack2(ctx, ctx.seat, friend2) ? -1 : 1) * cost;
  }
  return value;
}
function playView(rules, observation) {
  const { contract, call, friendReveal, seat, hand, playedTricks, trick } = observation;
  const declarer = contract.seat;
  const revealed = friendReveal?.kind === "first" ? friendReveal.winner : friendReveal?.playedBy;
  const friend2 = revealed == null || revealed === declarer ? null : revealed;
  const friendKnown = Boolean(friendReveal);
  const ownsCall = call.kind === "card" && hand.includes(call.card);
  const selfRole = seat === declarer ? "declarer" : friend2 === seat || !friendKnown && ownsCall ? "friend" : call.kind === "first" && !friendKnown ? "unknown" : "opposition";
  const counts = Array(5).fill(10 - playedTricks.length);
  for (const p of trick) counts[p.seat]--;
  const history = playedTricks.map((t) => ({ ...t, points: t.cards.reduce((n, p) => n + (p.card !== "JK" && ["10", "J", "Q", "K", "A"].includes(p.card.slice(1)) ? 1 : 0), 0) }));
  return {
    ...observation,
    rules,
    declarer,
    selfRole,
    friend: friend2,
    friendKnown,
    counts,
    playedTricks: history,
    trickNo: history.length + 1,
    bid: contract
  };
}
function publicSeed(ctx) {
  let hash = (ctx.declarer + 1) * 1103515245 + (ctx.seat + 1) * 12345 + ctx.target;
  const append = (n) => {
    hash = Math.imul(hash ^ n + 1, 16777619);
  };
  for (const card of ctx.hand) append(card);
  for (const t of ctx.history) for (const p of t.cards) append(p.card + 53 * p.seat);
  for (const p of ctx.trick) append(p.card + 53 * p.seat);
  return hash >>> 0;
}
function liveMasks(ctx) {
  const masks = [8191, 8191, 8191, 8191];
  const remove = (card) => {
    if (card !== joker) masks[suitOf(card)] &= ~(1 << rankOf(card));
  };
  remove(ctx.mighty);
  for (const t of ctx.history) for (const p of t.cards) remove(p.card);
  for (const p of ctx.trick) remove(p.card);
  return masks;
}
function rolloutLead(ctx, hand, seat, friend2, masks, jokerLive) {
  const attacking = attack2(ctx, seat, friend2);
  const counts = [0, 0, 0, 0], held = [0, 0, 0, 0];
  for (const c of hand) {
    if (c === joker || c === ctx.mighty) continue;
    counts[suitOf(c)]++;
    held[suitOf(c)] |= 1 << rankOf(c);
  }
  const outstanding = ctx.trump < 0 ? 0 : masks[ctx.trump] & ~held[ctx.trump];
  const trumps = ctx.trump < 0 ? 0 : counts[ctx.trump];
  let best = -Infinity, pick = hand[0], suit = -1, call = false;
  for (const card of hand) {
    let value, request = -1, invoke = false;
    if (card === ctx.mighty) {
      value = ctx.number >= 8 ? 2.65 : 0.5;
    } else if (card === joker) {
      let top = -Infinity;
      for (let s = 0; s < 4; s++) {
        const desirability = s === ctx.trump ? attacking && trumps >= 2 && outstanding ? 7 : -2 : -counts[s] + (masks[s] & ~held[s] ? 0.6 : -2);
        if (desirability > top) {
          top = desirability;
          request = s;
        }
      }
      value = ctx.number === 10 && !ctx.lastJoker ? -9 : ctx.number === 9 && !ctx.lastJoker ? 6 : 1.3 + (request === ctx.trump ? 0.9 : 0);
      if (ctx.number === 10 && !ctx.lastJoker) request = -1;
    } else {
      const s = suitOf(card), rank = rankOf(card);
      const unknown = masks[s] & ~held[s], higher = unknown >>> rank + 1;
      const master = !higher && Boolean(unknown);
      const trump = s === ctx.trump;
      value = master ? 3.5 + rank * 0.04 : 0.6 - rank * 0.11 - pointOf(card) * 1.05;
      if (trump && attacking && trumps >= 2 && outstanding)
        value += 1.6 + Math.min(1, trumps * 0.2) + (master ? 0.65 : 0);
      if (trump && !outstanding) value -= 2;
      if (!trump && counts[s] === 1 && trumps && !master) value += 0.7;
      if (!ctx.knownFriend && seat === ctx.declarer && ctx.called >= 0 && ctx.called !== joker && ctx.called !== ctx.mighty && suitOf(ctx.called) === s && ctx.called > card) value += 1.4;
      if (card === (ctx.trump === 3 ? 1 : 40) && jokerLive && !hand.includes(joker) && !(attacking && !ctx.knownFriend && ctx.called === joker)) {
        invoke = true;
        value += attacking ? 1.1 : 0.5;
      }
    }
    if (value > best) {
      best = value;
      pick = card;
      suit = request;
      call = invoke;
    }
  }
  return { seat, card: pick, suit, call };
}
function projectHand(ctx, deal, move, publicMasks, entryPlan = -1, secondPlan = 0, leadStats = null) {
  let pendingEntryPlan = entryPlan > 0;
  const local = { ...ctx };
  const hands = deal.hands.map((h) => h.slice()), masks = publicMasks.slice();
  let friend2 = deal.friend, trick = [...ctx.trick], next = move;
  let jokerLive = ctx.handSet.has(joker) || ctx.unknown.includes(joker);
  let points = hands[5].reduce((n, c) => n + pointOf(c), 0);
  for (const t of ctx.history) if (attack2(ctx, t.winner, friend2)) points += t.points;
  for (; ; ) {
    const { seat, card } = next;
    hands[seat].splice(hands[seat].indexOf(card), 1);
    trick.push(next);
    if (card === joker) jokerLive = false;
    else masks[suitOf(card)] &= ~(1 << rankOf(card));
    if (card === ctx.called) local.knownFriend = true;
    if (trick.length < 5) {
      const player = (seat + 1) % 5;
      const follow = followerMove2(local, hands[player], trick, player, friend2);
      next = { seat: player, card: follow, suit: -1, call: false };
      continue;
    }
    const won = winner(local, trick).seat;
    if (local.firstFriend && local.number === 1) {
      friend2 = won === ctx.declarer ? null : won;
      local.knownFriend = true;
    }
    if (attack2(ctx, won, friend2)) points += trickPoints2(trick);
    if (leadStats && local.number===ctx.number) {
      leadStats.firstOwn=won===ctx.seat;
      leadStats.banked=(attack2(ctx,won,friend2)?1:-1)*trickPoints2(trick);
    }
    if (local.number === 10) break;
    local.number++;
    trick = [];
    next = rolloutLead(local, hands[won], won, friend2, masks, jokerLive);
    if(secondPlan && won===ctx.seat && local.number===ctx.number+1)next=lead43Next(local,hands[won],masks,secondPlan,next);
    if (pendingEntryPlan && won === ctx.declarer && local.number <= ctx.number + 2) {
      next = plannedEntryLead(local, hands[won], won, masks, entryPlan, next);
      pendingEntryPlan = false;
    }
  }
  const made = points >= ctx.target;
  const chips = (points - ctx.target + (made ? 2 * (ctx.target - 13) : 0)) * (points === 20 || points <= 10 ? 2 : 1);
  const share = ctx.seat === ctx.declarer ? friend2 === null ? 2 : 1 : 1;
  const sign = attack2(ctx, ctx.seat, friend2) ? 1 : -1;
  if (entryPlan >= 0) return sign * chips * share;
  return sign * (0.7 * chips * share + points * 0.3);
}
function pickPlay42Unplanned(R, observations) {
  const options = observations.choices.plays;
  if (options.length === 1) return options[0];
  const ctx = prepare(playView(R, observations));
  const leadBack = jokerReturn(ctx, options);
  if (leadBack) return leadBack;
  const exact = ctx.number >= 9;
  const entry = entryDecision(ctx);
  const deals = sampleDeals(ctx, publicSeed(ctx), entry && ctx.number >= 8 ? 64 : entry === 2 ? 128 : exact ? 24 : 14);
  const masks = liveMasks(ctx);
  let highest = -Infinity, pick = options[0];
  for (const option of options) {
    const move = { ...encodePlay(option), seat: ctx.seat };
    const prior = strategicValue2(ctx, move);
    let score = 0;
    for (const deal of deals) {
      const trick = [...ctx.trick, move];
      if (exact) score += endgame2(ctx, deal, trick, move.card);
      else score += 0.65 * finishTrick2(ctx, deal, trick) + 0.9 * projectHand(ctx, deal, move, masks);
    }
    score = deals.length ? score / deals.length + prior * (exact ? 1e-4 : 0.75) : prior;
    if (score > highest) {
      highest = score;
      pick = option;
    }
  }
  if (entry === 1 && ctx.number < 8 && encodePlay(pick).card === ctx.mighty) {
    return reviewEntryTransfer(ctx, options, pick);
  }
  if (ctx.number === 8) return searchPlayEndgameV4(ctx, options, deals, pick, 0.12);
  return pick;
}
function strategicValue2(ctx, move) {
  const { card, call } = move, suit = suitOf(card), leading = !ctx.trick.length;
  const sameSuit = ctx.hand.filter((c) => suitOf(c) === suit && c !== ctx.mighty);
  const remaining = ctx.unknown.filter((c) => c !== ctx.mighty && suitOf(c) === suit);
  const higher = remaining.filter((c) => c > card).length;
  const trump = suit === ctx.trump;
  const attackRole = ctx.role === "declarer" || ctx.role === "friend";
  const trumps = ctx.hand.filter((c) => suitOf(c) === ctx.trump).length;
  const active = activeJoker(ctx, [...ctx.trick, move]);
  const holdingTime = Math.min(1, (10 - ctx.number) / 4);
  let value = 0;
  if (card === ctx.mighty) value -= 2.7 + 0.65 * holdingTime;
  else if (card === joker) {
    value -= active ? 1.7 + 0.65 * holdingTime : ctx.number === 1 ? 8 : 0;
    if (leading && ctx.number === 9 && !ctx.lastJoker) value += 1.6;
    if (leading && move.suit === ctx.trump && attackRole && trumps >= 3) value += 0.75;
  } else {
    value -= 0.033 * rankOf(card) + (trump ? 0.65 : 0);
    if (higher === 0 && remaining.length) value -= trump ? 0.75 : 0.58;
    if (!trump && sameSuit.length === 1 && trumps > 0 && higher > 0) value += 0.34;
    if (leading) {
      if (higher === 0) value += 0.64;
      if (trump && remaining.length > 0 && attackRole && trumps >= 3) {
        value += 1.15 + 0.3 * Math.min(3, trumps - 3) + (higher === 0 ? 0.82 : 0);
      }
      if (trump && !remaining.length) value -= 0.8;
      if (ctx.role === "declarer" && !ctx.knownFriend && ctx.called >= 0 && ctx.called !== ctx.mighty && ctx.called !== joker && suit === suitOf(ctx.called) && ctx.called > card) value += 0.84;
      if (ctx.role === "friend" && !ctx.knownFriend && card === ctx.called && card !== ctx.mighty) value += 0.35;
    }
  }
  if (call) {
    if (ctx.handSet.has(joker) || !ctx.unknown.includes(joker)) value -= 0.5;
    else if (!ctx.knownFriend && ctx.called === joker && attackRole) value -= 12;
    else value += attackRole ? 0.8 : 0.42;
  }
  if (!leading) {
    const best = winner(ctx, ctx.trick);
    const partner = ctx.role === "friend" && best.seat === ctx.declarer || ctx.knownFriend && attack2(ctx, ctx.seat, ctx.friend) === attack2(ctx, best.seat, ctx.friend);
    if (partner && (card === ctx.mighty || card === joker) && best.card !== joker) {
      const unbeatableOrdinary = best.card !== ctx.mighty && suitOf(best.card) === ctx.trump && !ctx.unknown.some((c) => suitOf(c) === ctx.trump && c > best.card);
      if (best.card === ctx.mighty || unbeatableOrdinary && trickPoints2(ctx.trick) < 3) value -= 5;
    }
  }
  return value;
}
var suits3 = ["S", "H", "D", "C"];
function bidFeatures(o, bid2) {
  const { suit, points } = bid2;
  const nt = Number(suit === "N");
  const mighty = suit === "S" ? "DA" : "SA";
  const cards = new Set(o.hand);
  const joker2 = Number(cards.has("JK")), master = Number(cards.has(mighty));
  const counts = suits3.map((s) => o.hand.filter((c) => c !== mighty && c[0] === s).length);
  const trumps = nt ? 0 : counts[suits3.indexOf(suit)];
  let tops = 0, backedKings = 0, queens = 0, cash = 0, potential = 0;
  for (const [i, side] of suits3.entries()) {
    if (side === suit) continue;
    const ranks3 = side === mighty[0] ? ["K", "Q", "J"] : ["A", "K", "Q"];
    const [a, k, q] = ranks3.map((r) => Number(cards.has(side + r)));
    tops += a;
    backedKings += k * (a ? 1 : counts[i] >= 2 ? 0.5 : 0.15);
    queens += q * (a && k ? 1 : counts[i] >= 3 ? 0.3 : 0.05);
    cash += a + a * k + a * k * q;
    potential += a && counts[i] >= 4 ? Math.min(counts[i] - 3, 3) : 0;
  }
  const ta = Number(cards.has(suit + "A")), tk = Number(cards.has(suit + "K"));
  const tq = Number(cards.has(suit + "Q"));
  const score = points - 14;
  const owners = new Set(o.bidHistory.filter((row) => !row.pass && row.seat !== o.seat).map((row) => row.seat));
  const pressure = Number(o.bid !== null), previous = o.bid?.points ?? 14;
  const sameSuit = Number(o.bidHistory.some((b) => b.seat !== o.seat && b.suit === suit));
  const passes = o.passed.filter(Boolean).length;
  return [
    master,
    joker2,
    master * joker2,
    trumps,
    Math.max(0, trumps - 3),
    ta,
    tk,
    tq,
    ta * tk,
    tops,
    backedKings,
    queens,
    cash,
    potential,
    counts.filter((n) => n < 2).length,
    score,
    score * score,
    pressure,
    previous - 14,
    owners.size,
    passes,
    sameSuit,
    nt,
    nt * master,
    nt * joker2,
    nt * tops,
    nt * cash,
    nt * potential,
    nt * score,
    nt * backedKings
  ];
}
function cheapestBids(o) {
  const legal = /* @__PURE__ */ new Map();
  for (const bid2 of o.choices.bids) {
    if (!legal.has(bid2.suit) || legal.get(bid2.suit).points > bid2.points) legal.set(bid2.suit, bid2);
  }
  return [...legal.values()];
}
function selectLearnedBid(o, weights3, incumbent, inertia = 2) {
  if (!o.choices.canPass || o.dealNo > 2) return incumbent;
  let best = { type: "pass" }, bestScore = incumbent.type === "pass" ? inertia : 0;
  for (const bid2 of cheapestBids(o)) {
    const x = bidFeatures(o, bid2);
    let value = weights3[0];
    for (let j = 0; j < x.length; j++) value += x[j] * weights3[j + 1];
    if (bid2.suit === incumbent.suit) value += inertia;
    if (value > bestScore) {
      bestScore = value;
      best = { type: "bid", ...bid2 };
    }
  }
  return best;
}
var weights2 = [-7.472132, 1.289934, 0.907, 2.281183, 0.609127, 1.097311, 0.36389, 0.883378, 1.372956, 1.937591, 0.871672, 0.977236, 0.996784, 0.585258, 0.210471, 2.0658, -1.970972, -0.156799, 0.039781, -0.665277, -0.625497, 0.135784, -0.825137, 2.29608, 0.262982, 1.101733, -0.494922, 0.039106, 0.250357, -0.952575, 0.311563];
var entry_default = {
  id: "astra_62_v3",
  label: "아스트라 6.2 v3",
  description: "공약과 패스의 예상 칩 차이를 학습하고, 추정한 상대 패로 남은 트릭을 끝까지 둬 봅니다.",
  selectContractAction(R, observations, situation) {
    const choice = selectContractAction(R, observations, situation);
    if (situation === "bid" && R.minBid === 14 && R.allowFirstFriend && !R.allowFirstJokerCall && !R.allowLastJoker) {
      return selectLearnedBid(observations, weights2, choice, 3);
    }
    return choice;
  },
  pickCardToPlay
};

// bid-weights.mjs
var bid_weights_default = { "T": [-1.825777, 0.838525, 1.0379, 0.805407, 0.087893, 0.651493, 0.733764, 0.283943, 0.310524, 0.941538, 0.478795, 0.297196, 1.271004, 0.124576, 0.188571, -0.672527, -0.780814, 0.156471, -0.465942, 0.434293, -0.202208, 0.605273, 0.309112, 0.043487, 0.031423, -0.238578, 0.388288, 0.602994, 0.615291, 0.395654, -0.294162, 4.510622, -0.341248, 0.38065, 0.87873, -0.119841, -0.160795, -0.58216, -0.091216, 0.141223, -1.795803, 0.078445, -0.021509, -0.353885, 0.295158, -0.148842, -0.297651, 0.499614], "N": [-1.708286, 0.088495, 0.732698, 0.501044, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.183003, 0.103059, -0.184706, 0.175598, 0.049711, 0.205868, 0.189836, 0.335063, 0.432408, 0.100149, 0.044195, -0.164668, 0.106996, 0.469155, 0.450516, 0.210448, -0.094721, 2.905946, -0.076254, 0.24844, 0.375433, 0.051566, 0.085351, -0.167769, -0.229483, 0.132331, -0.238222, 0.114761, -0.122207, -0.304101, 0.48081, -0.130276, 0.510706, 0.127201], "pass": [-5.470608, 1.557576, 1.996291, -1.74481, -0.283863, 0.241269, 0.370954, 0.538213, 0.209665, 0.151782, 0.119032, -0.556377, -0.275439, -0.536619, 0.287271, 0.300888, -0.105253, -0.189642, -0.386284, 0.373403, -2.053304, 1.462065, 1.159638, 0.586346, 0.239328, 0.594986, 0.547394, 0.158548, -4.455891, 0.257457, 0.421576, 4.185063] };

// bid-features.mjs
var suits4 = ["S", "H", "D", "C"];
function analyze(hand, suit) {
  const mighty = suit === "S" ? "DA" : "SA", cards = new Set(hand);
  const master = +cards.has(mighty), joker2 = +cards.has("JK");
  let trumps = 0, trump = [0, 0, 0, 0, 0], sideTop = 0, sideK = 0, sideQ = 0, sideJack = 0, sideCash = 0;
  let short = 0, voids = 0, sidePoints = 0, sideLength = 0, sideLong = 0, loose = 0, low = 0, totalAces = 0;
  for (const side of suits4) {
    const held = hand.filter((c) => c[0] === side && c !== mighty);
    const size = held.length, ranks3 = side === mighty[0] ? ["K", "Q", "J", "10", "9"] : ["A", "K", "Q", "J", "10"];
    const [a, k, q, j, t] = ranks3.map((r) => +cards.has(side + r));
    totalAces += a;
    if (side === suit) {
      trumps = size;
      trump = [a, k, q, j, t];
      continue;
    }
    sideTop += a;
    sideK += k * (a ? 1 : size > 1 ? 0.57 : 0.24);
    sideQ += q * (a && k ? 1 : size > 2 ? 0.35 : 0.12);
    sideJack += j * (a && k && q ? 1 : size > 3 ? 0.3 : 0.07);
    sideCash += a * k + a * k * q;
    voids += size === 0;
    short += size <= 1;
    const pts = held.filter((c) => /^(10|J|Q|K|A)$/.test(c.slice(1))).length;
    sidePoints += pts;
    loose += Math.max(0, pts - (a + a * k + a * k * q));
    low += Math.max(0, size - pts);
    sideLength = Math.max(sideLength, size);
    sideLong += Math.max(0, size - 3) * (a + 0.55 * k + 0.28 * q);
  }
  const [ta, tk, tq, tj, tt] = trump;
  const strength2 = 1.6 * master + 1.5 * joker2 + 0.8 * trumps + ta + 0.65 * tk + 0.35 * tq + sideTop + 0.6 * sideK + 0.32 * sideQ + 0.5 * sideCash + 0.2 * sideLong;
  const pointCount = hand.filter((c) => c !== "JK" && /^(10|J|Q|K|A)$/.test(c.slice(1))).length;
  return {
    master,
    joker: joker2,
    trumps,
    trump,
    ta,
    tk,
    tq,
    tj,
    tt,
    sideTop,
    sideK,
    sideQ,
    sideJack,
    sideCash,
    voids,
    short,
    sidePoints,
    loose,
    low,
    sideLength,
    sideLong,
    strength: strength2,
    totalAces,
    pointCount
  };
}
function inspectBidHand(hand) {
  return Object.fromEntries([...suits4, "N"].map((s) => [s, analyze(hand, s)]));
}
function bidVector(analyses, suit, points, prior, passed) {
  const a = analyses[suit], p = prior && analyses[prior.suit], t = points - 15, nt = suit === "N";
  const st = a.strength - (nt ? 4.5 : 7.5);
  const other = Math.max(...suits4.filter((s) => s !== suit).map((s) => analyses[s].strength)) - 7.5;
  const pressure = +!!p, priorLevel = prior ? prior.points - 14 : 0;
  return [
    a.master,
    a.joker,
    a.master * a.joker,
    a.trumps,
    Math.max(0, a.trumps - 3),
    a.ta,
    a.tk,
    a.tq,
    a.tj,
    a.tt,
    a.ta * a.tk,
    a.ta * a.tk * a.tq,
    a.trumps * (a.ta + 0.65 * a.tk),
    a.sideTop,
    a.sideK,
    a.sideQ,
    a.sideJack,
    a.sideCash,
    a.sideLong,
    a.sideLength,
    a.short,
    a.voids,
    a.sidePoints,
    a.loose,
    a.low,
    a.pointCount,
    a.master * a.sideTop,
    a.joker * a.sideTop,
    st,
    st * st / 8,
    Math.max(0, st - 1),
    Math.max(0, -st - 1),
    other,
    Math.max(0, other - st),
    a.master * other,
    a.joker * other,
    t,
    t * t,
    t * st,
    t * Math.max(0, st),
    t * (a.master + a.joker),
    pressure,
    priorLevel,
    pressure * +(prior?.suit === suit),
    pressure * (p?.trumps ?? 0),
    pressure * (p?.master ?? 0),
    passed / 4
  ];
}
function passVector(a, prior, passed) {
  const ordinary = suits4.map((s) => a[s]).sort((x, y) => y.strength - x.strength);
  const best = ordinary[0], next = ordinary[1], no = a.N, p = prior && a[prior.suit];
  const priorLevel = prior ? prior.points - 14 : 0;
  return [
    no.master,
    no.joker,
    no.master * no.joker,
    best.master,
    best.strength,
    next.strength,
    no.strength,
    no.sideTop,
    no.sideK,
    no.sideQ,
    no.sideCash,
    no.sideLong,
    no.sideLength,
    no.pointCount,
    best.trumps,
    best.ta,
    best.tk,
    best.tq,
    best.voids,
    prior ? 1 : 0,
    priorLevel,
    +(prior?.suit === "N"),
    p?.master ?? 0,
    p?.joker ?? 0,
    p?.trumps ?? 0,
    p?.ta ?? 0,
    p?.strength ?? 0,
    priorLevel * (p?.master ?? 0),
    priorLevel * (p?.trumps ?? 0),
    passed / 4,
    +(prior?.suit === "N") * no.master
  ];
}

// bid-policy.mjs
function prediction(w, features) {
  return features.reduce((score, value, i) => score + value * w[i + 1], w[0]);
}
function selectV4Bid(R, o, incumbent, margin = 1) {
  if (R.minBid !== 14 || !R.allowFirstFriend || R.allowFirstJokerCall || R.allowLastJoker || !o.choices.canPass || o.dealNo > 2) return incumbent;
  const legal = /* @__PURE__ */ new Map();
  for (const bid2 of o.choices.bids) {
    if (!legal.has(bid2.suit) || legal.get(bid2.suit).points > bid2.points) legal.set(bid2.suit, bid2);
  }
  const a = inspectBidHand(o.hand), passed = o.passed.filter(Boolean).length;
  let best = { type: "pass" }, value = prediction(bid_weights_default.pass, passVector(a, o.bid, passed)) + margin;
  for (const bid2 of legal.values()) {
    const nt = bid2.suit === "N", x = bidVector(a, bid2.suit, bid2.points, o.bid, passed);
    const score = prediction(nt ? bid_weights_default.N : bid_weights_default.T, x) * (nt ? 4 : 2);
    if (score > value) {
      best = { type: "bid", ...bid2 };
      value = score;
    }
  }
  return best;
}

// astra-v4-entry.mjs
var astra_v4_entry_default = {
  id: "astra_62_v4_4_1",
  label: "아스트라 6.2 v4.4.1",
  description: "선공할 때 같은 무늬의 짱카를 높은 순으로 내고, 기루다 A 프렌드에게는 낮은 기루다로 선을 건넵니다.",
  selectContractAction(R, o, situation) {
    return reviewSweepContract(R, o, situation, obs => {
      const prior = entry_default.selectContractAction(R, obs, situation);
      return situation === "bid" ? selectV4Bid(R, obs, prior) : prior;
    });
  },
  pickCardToPlay: entry_default.pickCardToPlay
};
export {
  astra_v4_entry_default as default
};

function alliedJokerControl(ctx, trick, number) {
  return ctx.knownFriend && ctx.friend != null && activeJoker(ctx, trick, number) &&
    trick.some(p => p.seat === ctx.friend && p.card === joker);
}

function entryDecision(ctx) {
  if (ctx.seat !== ctx.declarer) return 0;
  if (ctx.handSet.has(ctx.mighty) && alliedJokerControl(ctx, ctx.trick, ctx.number)) return 1;
  if (ctx.trick.length) return 0;
  for (let i = Math.max(0,ctx.history.length-2); i < ctx.history.length; i++) {
    const cards = ctx.history[i].cards;
    const ours = cards.find(p => p.seat === ctx.seat);
    const friendIndex = cards.findIndex(p => p.card === joker && p.seat === ctx.friend);
    const ourIndex = cards.indexOf(ours);
    if (friendIndex < 0 || friendIndex >= ourIndex || !alliedJokerControl(ctx,cards,i+1)) continue;
    if (ours.card===ctx.mighty && ctx.history.slice(i).every(t=>t.winner===ctx.seat)) return 2;
  }
  return 0;
}

function plannedEntryLead(ctx, hand, seat, masks, plan, standard) {
  if (plan===0 || ctx.trump<0) return standard;
  let lowest=-1, highest=-1, ownMask=0;
  for (const c of hand) if (c !== joker && c !== ctx.mighty && suitOf(c) === ctx.trump) {
    ownMask |= 1 << rankOf(c);
    if (lowest === -1 || c<lowest) lowest=c;
    if (c>highest) highest=c;
  }
  let outstanding = masks[ctx.trump] & ~ownMask;
  for(const c of ctx.discarded) if(suitOf(c)===ctx.trump) outstanding&=~(1<<rankOf(c));
  if (lowest===-1 || !outstanding) return standard;
  const card = plan===1 ? lowest : highest;
  return {seat,card,suit:-1,call:false};
}

function projectedEntryScores(ctx,options,deals) {
  const masks=liveMasks(ctx);
  return options.map(option=>{
    const move={...encodePlay(option),seat:ctx.seat};
    const plans=ctx.trump<0 ? 1 : 3;
    const outcomes=Array.from({length:plans},()=>new Float64Array(deals.length));
    const totals=Array.from({length:2},()=>new Float64Array(plans));
    for(let i=0;i<deals.length;i++) for(let p=0;p<plans;p++){
      const value=projectHand(ctx,deals[i],move,masks,p);
      outcomes[p][i]=value;
      totals[i%2][p]+=value;
    }
    // Choose the follow-up plan on the other half of the worlds. A lucky
    // continuation cannot select itself on the very boards used to price it.
    const winners=totals.map(row=>{
      let best=0;
      for(let p=1;p<row.length;p++) if(row[p]>row[best])best=p;
      return best;
    });
    const paired=outcomes[0].map((_,i)=>outcomes[winners[1-i%2]][i]);
    const mean=paired.reduce((n,x)=>n+x,0)/paired.length;
    // Modest preference for saving masters when continuation values tie.
    const value=mean+0.12*strategicValue2(ctx,move);
    return {option,card:move.card,paired,value};
  });
}

function chooseEntryCard(ctx,options) {
  const deals=sampleDeals(ctx,publicSeed(ctx),96);
  if(deals.length<12)return null;
  const ranked=projectedEntryScores(ctx,options,deals);
  for(const row of ranked){
    // Bank a vulnerable honor in the guaranteed trick if the projected
    // continuation is close. A master has a separate secure scoring opportunity.
    const c=row.card;
    if(c!==ctx.mighty && pointOf(c) && ctx.unknown.some(other =>
      other!==joker && other!==ctx.mighty && suitOf(other)===suitOf(c) && rankOf(other)>rankOf(c)))
      row.value+=0.8;
  }
  ranked.sort((a,b)=>b.value-a.value);
  const first=ranked[0];
  if(first.card!==ctx.mighty)return first.option;
  const keep=ranked.find(row=>row.card!==ctx.mighty);
  if(!keep)return first.option;
  const diff=first.paired.map((v,i)=>v-keep.paired[i]);
  const n=diff.length, mean=diff.reduce((s,v)=>s+v,0)/n;
  const se=Math.sqrt(diff.reduce((s,v)=>s+(v-mean)**2,0)/(n*(n-1)));
  // A free trick is already secured. Spend the only card that beats the
  // friendly Joker only if the forecasted lead transfer survives sampling noise.
  return first.value-keep.value>0.5+se ? first.option : keep.option;
}

function reviewEntryTransfer(ctx, options, original) {
  const seed=publicSeed(ctx), masks=liveMasks(ctx);
  const moves=options.map(p=>({...encodePlay(p),seat:ctx.seat}));
  const total=moves.map(m=>0.75*strategicValue2(ctx,m));
  const groups=12;
  for(let i=0;i<groups;i++){
    const deals=sampleDeals(ctx,(seed+Math.imul(0x9e3779b9,i))>>>0,14);
    if(!deals.length)return original;
    for(let j=0;j<moves.length;j++){
      const move=moves[j];
      let score=0;
      for(const deal of deals)score+=0.65*finishTrick2(ctx,deal,[...ctx.trick,move])+
        0.9*projectHand(ctx,deal,move,masks);
      total[j]+=score/(groups*deals.length);
    }
  }
  const mighty=moves.findIndex(m=>m.card===ctx.mighty);
  const save=Math.max(...total.filter((_,j)=>j!==mighty));
  if(save-total[mighty]<=1.5)return original;
  return chooseEntryCard(ctx,options) ?? original;
}

function jokerReturn(ctx, options) {
  if (ctx.trick.length || ctx.trump < 0 || ctx.called !== joker ||
      ctx.role !== 'friend' || ctx.friend !== ctx.seat ||
      ctx.number < 3 || ctx.number >= 8) return null;
  const prev=ctx.history.at(-1);
  if (prev.winner!==ctx.seat || !prev.cards.some(p=>p.seat===ctx.seat && p.card===joker) ||
      !activeJoker(ctx,prev.cards,ctx.number-1)) return null;
  const isTrump=c=>c!==ctx.mighty && c!==joker && suitOf(c)===ctx.trump;
  if (!ctx.hand.some(isTrump) || !ctx.hand.some(c=>!isTrump(c)) ||
      !ctx.unknown.some(isTrump)) return null;
  const rows=ctx.rows.filter(r=>isTrump(r.card));
  // Has declarer shown out? Can any opponent still follow trump?
  if (!rows.some(r=>r.owners.some(o=>o.seat===ctx.declarer)) ||
      !rows.some(r=>r.owners.some(o=>o.seat<5 && o.seat!==ctx.declarer && o.seat!==ctx.seat))) return null;
  const mightyRow=ctx.rows.find(r=>r.card===ctx.mighty);
  // If the public record or our own hand rules out a live Mighty, leave
  // control to the ordinary play / endgame policy.
  if (!mightyRow?.owners.some(o=>o.seat===ctx.declarer)) return null;
  // A Joker call is evidence for a Mighty held by declarer. Stratify a
  // plausible alternative in which declarer made a different convention call.
  const seed=publicSeed(ctx);
  const draw=(withMighty,n,salt)=>{
    const constrained=ctx.rows.map(row=>row!==mightyRow ? row : {
      ...row, owners:row.owners.filter(o=>(o.seat===ctx.declarer)===withMighty)
    });
    return sampleDeals({...ctx,rows:constrained},(seed^salt)>>>0,n);
  };
  const likely=draw(true,40,0x057a2ab1);
  if (likely.length<12) return null;
  const other=draw(false,8,0x7ba2d569);
  const deals=likely.concat(other);
  const masks=liveMasks(ctx);
  // Value drawing enemy trumps early, including when the friend's last small
  // trump is a lead through to a long-trump declarer. Scale down when most
  // remaining trump cards belong to declarer, the friend, or the burial.
  let pressure=0;
  for (const d of deals) {
    const trumps=d.hands.slice(0,5).map(h=>h.filter(isTrump).length);
    const foes=trumps.filter((n,s)=>s!==ctx.declarer && s!==ctx.seat && n>0).length;
    pressure+=foes*Math.min(1,trumps[ctx.declarer]/2);
  }
  pressure/=deals.length;
  if (pressure<0.25) return null;
  let best=-Infinity, choice=null;
  for (const option of options) {
    const m={...encodePlay(option),seat:ctx.seat};
    let value=0;
    for (const d of deals) value+=projectHand(ctx,d,m,masks,0);
    value/=deals.length;
    value+=0.18*strategicValue2(ctx,m);
    if (isTrump(m.card)) value+=1.45*pressure;
    if (value>best) {best=value;choice=option;}
  }
  return choice;
}

function hasSweepShape(ten, suit, buried = []) {
  const cards = new Set(ten), mighty = suit === 'S' ? 'DA' : 'SA';
  const specials=Number(cards.has(mighty))+Number(cards.has('JK'));
  if (specials===2) return true;
  const ranks = ['A','K','Q','J','10','9','8','7','6','5','4','3','2'];
  const buriedCards = new Set(buried);
  let trumps = 0, topTrumps = 0, sideWinners = 0, sideEntries = 0;
  for (const s of ['S','H','D','C']) {
    const n = ten.filter(c=>c[0] === s && c!==mighty).length;
    let top = 0;
    for (const r of ranks) {
      const c = s+r;
      // The Mighty is not an ordinary suit stopper. Known discards are dead.
      if (c === mighty || buriedCards.has(c)) continue;
      if (!cards.has(c)) break;
      top++;
    }
    if (s === suit) { trumps = n; topTrumps = top; }
    else {sideWinners += top;sideEntries += Number(top>0);}
  }
  const canCallJoker = cards.has(suit === 'C' ? 'S3' : 'C3');
  const recruitable=!(buried.includes(mighty)||buried.includes('JK'));
  if (specials===1 && recruitable) {
    // Calling the other special plausibly supplies one extra entry, not
    // seven winners. Require ordinary controls independent of that entry.
    if (suit==='N') return sideWinners>=7 && (sideEntries>=2 || sideWinners>=8);
    return trumps>=3 && topTrumps>=1 && trumps+sideWinners>=7 &&
      (topTrumps>=2 && (sideEntries>=1 || trumps>=7) ||
       trumps>=5 && sideEntries>=2 && sideWinners>=3);
  }
  if (!recruitable && !specials) return false;
  if (suit === 'N') return sideWinners >= 9 && (canCallJoker || specials===1);
  // A long, top-solid trump suit can draw the defense before cashing side
  // winners. The Joker call or exceptional length is another route to control.
  // This describes a plausible sweep; it is never treated as a certain win.
  const outside = 13 - trumps - buried.filter(c=>c[0] === suit).length;
  const strongTop = topTrumps >= Math.min(5, Math.max(3, outside));
  return trumps >= 6 && strongTop && trumps + sideWinners >= 9 &&
    (canCallJoker || trumps >= 8 || topTrumps >= 6);
}
function reviewSweepContract(R, o, situation, earlier) {
  if (situation === 'friend') return earlier(o);
  const result = earlier(o);
  if (situation === 'bid') {
    if (result.type !== 'bid' || result.points !== 20 || hasSweepShape(o.hand,result.suit)) return result;
    const bids = o.choices.bids.filter(b=>b.points < 20 || hasSweepShape(o.hand,b.suit));
    if (!bids.length) return o.choices.canPass ? {type:'pass'} : result;
    const alternative = earlier({...o, choices:{...o.choices,bids}});
    if (alternative.type==='pass' && o.choices.canPass ||
        alternative.type==='bid' && bids.some(b=>b.suit===alternative.suit && b.points===alternative.points)) return alternative;
    return o.choices.canPass ? {type:'pass'} : {type:'bid', ...bids[0]};
  }
  const old = result.contract ?? o.bid;
  if (old?.points !== 20) return result;
  const canKeep = action => {
    const buried = action.cards, suit = (action.contract ?? o.bid).suit;
    return hasSweepShape(o.hand.filter(c=>!buried.includes(c)),suit,buried);
  };
  if (canKeep(result)) return result;
  const contracts = o.choices.contracts.filter(c=>{
    if (c.points < 20) return true;
    if (c.suit === old.suit) return false;
    return canKeep(earlier({...o,choices:{...o.choices,contracts:[c]}}));
  });
  if (!contracts.length) return result; // A 20 already promised cannot be lowered.
  const alternative = earlier({...o,choices:{...o.choices,contracts}});
  const submission = alternative.contract ?? o.bid;
  if (contracts.some(c=>c.suit===submission.suit && c.points===submission.points) &&
      (submission.points<20 || canKeep(alternative))) return alternative;
  const first=contracts.find(c=>c.points<20) ?? contracts[0];
  const narrowed=earlier({...o,choices:{...o.choices,contracts:[first]}});
  return {cards:narrowed.cards,contract:first};
}

function lead43Situation(ctx,options,incumbent) {
  if (ctx.trump<0 || ctx.trick.length || ctx.number<2 || ctx.number>7 ||
      !(ctx.role==='friend'||ctx.role==='declarer')) return null;
  const tr=ctx.trump, me=ctx.seat;
  const normal=c=>c!==ctx.mighty&&c!==joker, trump=c=>normal(c)&&suitOf(c)===tr;
  const trumps=ctx.hand.filter(trump).sort((a,b)=>a-b);
  if(!trumps.length||!ctx.unknown.some(trump))return null;
  const best=trumps.at(-1), highBlocked=ctx.unknown.some(c=>trump(c)&&c>best);
  const baseline=cardIndex(incumbent.card);
  const sideMaster=c=>normal(c)&&suitOf(c)!==tr&&pointOf(c)&&
    !ctx.unknown.some(x=>normal(x)&&suitOf(x)===suitOf(c)&&x>c);
  const masters=ctx.hand.filter(sideMaster);
  const followOn=t=>t?.winner===me && (t.cards.some(p=>p.seat===me&&p.card===joker)&&ctx.called===joker ||
    t.cards[0].seat===ctx.declarer && ledSuit(t.cards)===tr && trump(t.cards.find(p=>p.seat===me).card));
  const prev=ctx.history.at(-1);
  const lastReturn=ctx.role==='friend'&&followOn(prev);
  // Reconstruct the plan from public plays after recovery, a human takeover
  // or a fresh worker. No per-seat state can survive into another deal.
  const cashThenReturn=ctx.role==='friend' && prev?.winner===me && prev.cards[0].seat===me &&
    normal(prev.cards[0].card)&&suitOf(prev.cards[0].card)!==tr&&pointOf(prev.cards[0].card)&&
    followOn(ctx.history.at(-2));
  let kind;
  if(ctx.role==='friend'){
    if(!ctx.knownFriend||ctx.friend!==me||(!lastReturn&&!cashThenReturn))return null;
    if(!ctx.rows.some(row=>trump(row.card)&&row.owners.some(o=>o.seat<5&&o.seat!==ctx.declarer&&o.seat!==me)))return null;
    if(!ctx.rows.some(row=>trump(row.card)&&row.owners.some(o=>o.seat===ctx.declarer)))return null;
    if(cashThenReturn)kind='afterCash';
    else if(prev.cards.some(p=>p.seat===me&&p.card===joker)){
      // Preserve the parent Joker policy when there is no side honor to
      // compare against; don't turn an irrelevant small discard into a plan.
      if(!masters.length)return null;
      kind='joker';
    } else {
      if(rankOf(best)<9||(!highBlocked&&trump(baseline)))return null;
      kind='request';
    }
  }else{
    if(!normal(baseline)||trump(baseline)||sideMaster(baseline)||trumps.length<3||!highBlocked)return null;
    const s=suitOf(baseline);
    const vulnerable=ctx.history.some(t=>ledSuit(t.cards)===s&&t.cards.some(p=>
      p.seat!==me && p.seat!==ctx.friend && trump(p.card)));
    if(!vulnerable&&!(trumps.length>=4 && trumps.length+2>=ctx.hand.length)) return null;
    kind=vulnerable?'cut':'long';
  }
  // Avoid an unneeded Joker call at equality; otherwise retain the exact
  // declaration chosen by the baseline as one of the alternatives.
  const legal=c=>options.find(p=>cardIndex(p.card)===c&&!p.jokerCall);
  const candidates=[incumbent];
  const add=p=>{ if(p&&!candidates.some(q=>q.card===p.card&&q.suit===p.suit&&!!q.jokerCall===!!p.jokerCall))candidates.push(p); };
  add(legal(trumps[0]));
  if(!highBlocked||kind==='request')add(legal(best));
  if(kind==='joker'||kind==='request') for(const c of masters){add(legal(c));}
  if(candidates.length<2)return null;
  return {kind,trump,sideMaster,candidates};
}

function lead43Worlds(ctx,kind) {
  const seed=publicSeed(ctx)^0x1da36f9e;
  const r=ctx.rows.find(row=>row.card===ctx.mighty);
  if(ctx.role!=='friend'||ctx.called!==joker||!r?.owners.some(o=>o.seat===ctx.declarer))return sampleDeals(ctx,seed,40);
  const draw=(owns,n,salt)=>sampleDeals({...ctx,rows:ctx.rows.map(row=>row!==r?row:
    {...r,owners:r.owners.filter(o=>(o.seat===ctx.declarer)===owns)})},(seed^salt)>>>0,n);
  return [...draw(true,32,0x712b23),...draw(false,8,0x2e64a3)];
}

function lead43Next(ctx,hand,masks,mode,standard) {
  if(!mode)return standard;
  const trumps=hand.filter(c=>c!==ctx.mighty&&c!==joker&&suitOf(c)===ctx.trump).sort((a,b)=>a-b);
  if(!trumps.length)return standard;
  let outs=masks[ctx.trump];
  for(const c of [...trumps,...ctx.discarded.filter(c=>suitOf(c)===ctx.trump)])outs&=~(1<<rankOf(c));
  if(!outs)return standard;
  const c=(outs>>>(rankOf(trumps.at(-1))+1))===0 ? trumps.at(-1) : trumps[0];
  return {seat:ctx.seat,card:c,suit:-1,call:false};
}

function lead43Pick(ctx,plan,incumbent) {
  const {kind,trump,sideMaster,candidates}=plan;
  const worlds=lead43Worlds(ctx,kind);
  if(worlds.length<12)return incumbent;
  const masks=liveMasks(ctx);
  let best=-Infinity,selected=incumbent;
  const risk=worlds.reduce((v,d)=>v+d.hands.slice(0,5).filter((h,s)=>s!==ctx.declarer&&s!==d.friend&&h.some(trump)).length,0)/worlds.length;
  if(risk<.35)return incumbent;
  for(const option of candidates){
    const move={...encodePlay(option),seat:ctx.seat};
    const t=trump(move.card);
    // Cross-validate the continuation choice on disjoint common samples.
    // No knowledge of the actual deal or a particular sampled opposing hand
    // is used to select the second card. If the lead is lost, both plans
    // follow the identical ordinary policy for whoever is on lead.
    const sums=[[0,0],[0,0]];
    const cash=sideMaster(move.card);
    const singleton=cash&&ctx.hand.filter(c=>suitOf(c)===suitOf(move.card)).length===1;
    let retain=0;
    const explore=kind!=='afterCash'&&(t||sideMaster(move.card));
    for(let i=0;i<worlds.length;i++){
      const stats={banked:0,firstOwn:false};
      const a=projectHand(ctx,worlds[i],move,masks,0,0,stats);
      retain+=Number(stats.firstOwn);
      const b=explore&&stats.firstOwn?projectHand(ctx,worlds[i],move,masks,0,1):a;
      const trickCredit=.50*stats.banked;
      sums[i&1][0]+=a+trickCredit;sums[i&1][1]+=b+trickCredit;
    }
    let score=(sums[0][Number(sums[1][1]>sums[1][0])]+sums[1][Number(sums[0][1]>sums[0][0])])/worlds.length;
    // If the side honor wins, the trump request is still available on the
    // next trick. A short honor is particularly time sensitive: passing the
    // lead can strand it and gives enemies one more chance to become void.
    if(cash && (kind==='joker'||kind==='request')){
      const wins=retain/worlds.length;
      score+=wins*(risk*.85+(singleton?2.3:.65))-(1-wins)*.50;
    }
    if(t){
      score+=risk*(kind==='afterCash'?1.4:kind==='request'?.85:kind==='cut'?1.7:kind==='long'?.65:.80);
      if(kind==='request'&&rankOf(move.card)>=10)score+=.35;
    }
    score+=.2*strategicValue2(ctx,move)+(option===incumbent?.22:0);
    if(score>best){best=score;selected=option;}
  }
  return selected;
}
function pickCardToPlay(R,o){
    const original=pickPlay42Unplanned(R,o);
    if (o.trick.length || o.contract.suit==='N' || o.playedTricks.length<1 ||
        o.playedTricks.length>6 || o.choices.plays.length<2) return original;
    const ctx=prepare(playView(R,o)),plan=lead43Situation(ctx,o.choices.plays,original);
    return plan?lead43Pick(ctx,plan,original):original;
  }

function burialPlans43(o,contract,prior) {
  const {suit}=contract, hand=o.hand, trump=SUITS.indexOf(suit),m=mightyCard(suit),t13=shape(hand), ids=hand.map(cardIndex);
  const legal=ids.map((v,i)=>i).filter(i=>hand[i]!==m && hand[i]!=='JK');
  const picks=new Array(4).fill(null), priorSet=new Set(prior), point=c=>c!=='JK' && rankOf(cardIndex(c))>=8;
  let neighbor=null, guardPlan=null;
  const weights=[[.76,1.1,.55],[1.02,.85,.45],[.50,1.4,.5],[.76,1.04,1.08]];
  const mIdx=suitOf(cardIndex(m));
  for(let i=0;i<legal.length-2;i++)for(let j=i+1;j<legal.length-1;j++)for(let k=j+1;k<legal.length;k++){
    const removed=[legal[i],legal[j],legal[k]],bur=[0,0,0,0];
    let bank=0,tie=0;
    for(const idx of removed){
      const v=ids[idx];bur[suitOf(v)]|=1<<rankOf(v);bank+=point(hand[idx]);tie+=rankOf(v)*.0001;
    }
    let masters=0,support=0,short=0,tl=trump<0?0:length[t13[trump]&~bur[trump]],trumpQuality=0;
    for(let s=0;s<4;s++){
      const pool=8191 & ~(s===mIdx?4096:0);
      const live=pool & ~bur[s], kept=live & t13[s], n=length[kept];
      let gaps=0, ownAbove=0;
      for(let bit=4096;bit>0;bit>>=1){
        if(!(bit&live))continue;
        if(!(bit&kept)){gaps++;continue;}
        if(s===trump){
          trumpQuality+=gaps===0?1.85:gaps===1?.95:gaps===2?.44:.13;
        }else if(!gaps)masters+=1.82*(1-.075*Math.min(5,ownAbove));
        else {
          const guards=n-1-ownAbove;
          // Kx and Qxx can become entries after opponents lose higher cards.
          const stop=gaps===1?(guards>=1?.89:.37):gaps===2?(guards>=2?.43:guards===1?.245:.055):
            gaps===3&&guards>=2?.17:0;
          support+=stop;
        }
        ownAbove++;
      }
      if(s!==trump && trump>=0)short+=n===0?1:n===1?.47:n===2?.09:0;
    }
    const cards=removed.map(idx=>hand[idx]);
    // One-change proposals retain the rest of a proven burial. In particular,
    // a guarded K outside trumps can earn the lead even when not yet high.
    if(cards.filter(c=>priorSet.has(c)).length===2){
      const score=bank*.76+masters+support*1.30+short*.72*Math.min(1.18,tl/3)+trumpQuality+tl*.93-tie;
      if(!neighbor||score>neighbor.score)neighbor={cards,score};
      const saved=prior.find(c=>!cards.includes(c));
      const s=suitOf(cardIndex(saved)), bit=1<<rankOf(cardIndex(saved)),mask=8191&~bur[s]&~(s===mIdx?4096:0);
      const own=t13[s]&mask,above=mask&~own&~(bit*2-1);
      if(s!==trump&&bit>=1024&&length[above]<=1&&length[own&(bit-1)]>0 &&
          (!guardPlan||score>guardPlan.score))guardPlan={cards,score};
    }
    for(let p=0;p<weights.length;p++){
      const [pb,ps,pv]=weights[p];
      const score=bank*pb+masters+support*ps+short*pv*Math.min(1.18,tl/3)+trumpQuality+tl*.93-tie;
      if(!picks[p]||score>picks[p].score)picks[p]={cards,score};
    }
  }
  const key=cards=>[...cards].sort().join('/');
  return [...new Map([prior,...[...picks,neighbor,guardPlan].filter(Boolean).map(p=>p.cards)].map(cs=>[key(cs),cs])).values()];
}
function burialRank43(R,o,a){
  const contract=a.contract??o.bid;
  if(a.cards.length!==3||o.hand.length!==13||!contract||R.scoringVersion!=='contract-reward-13-v3')return a;
  const plans=burialPlans43(o,contract,a.cards);
  if(plans.length<2)return a;
  const ti=SUITS.indexOf(contract.suit),m=mightyCard(contract.suit),seat=o.seat;
  const known=[...o.hand].sort(),seed=known.reduce((h,c)=>Math.imul(h^cardIndex(c),16777619)>>>0,370921+seat);
  const choices={friends:[{kind:'none'},...Object.keys(index).concat('JK').map(card=>({kind:'card',card}))]};
  const options=[];let worlds=null;
  for (const cards of plans){
    const kept=o.hand.filter(c=>!cards.includes(c));
    if (contract.points===20 && !hasSweepShape(kept,contract.suit,cards) && options.length)continue;
    const call=friend({bid:contract,hand:kept,discarded:cards,choices});
    const ctx=prepare({bid:contract,bidHistory:o.bidHistory,seat,declarer:seat,selfRole:'declarer',
      friendKnown:call.kind==='none',friend:null,call,hand:kept,handSet:new Set(kept),
      discarded:cards,trick:[],playedTricks:[],trickNo:1,counts:[10,10,10,10,10],rules:R});
    if(worlds===null)worlds=sampleDeals(ctx,seed,36);
    if(!worlds.length)return a;
    const masks=liveMasks(ctx);
    for(const c of ctx.discarded)masks[suitOf(c)]&=~(1<<rankOf(c));
    let legal=ctx.hand.filter(c=>suitOf(c)!==ti);
    if(!legal.length)legal=ctx.hand;
    const ordinary=legal.filter(c=>c!==joker);
    const lead=rolloutLead(ctx,ordinary.length?ordinary:legal,seat,null,masks,ctx.unknown.includes(joker));
    if(!R.allowFirstJokerCall)lead.call=false;
    const values=[];
    for(const base of worlds){
      const hands=base.hands.slice();hands[seat]=ctx.hand;hands[5]=ctx.discarded;
      const friendSeat=ctx.called<0?-1:hands.findIndex((h,s)=>s!==5&&s!==seat&&h.includes(ctx.called));
      values.push(projectHand(ctx,{hands,friend:friendSeat<0?null:friendSeat},lead,masks,0));
    }
    const features=retainedFeatures(kept,cards,contract.suit,o.bidHistory,seat,R);
    const estimate=expectedUnit(scoreDistribution(features,ti<0),contract)/(ti<0?2:1);
    options.push({cards,values,estimate});
  }
  const base=options[0];let best=null,top=0;
  for(const opt of options.slice(1)){
    const n=opt.values.length,ds=opt.values.map((v,i)=>v-base.values[i]),mean=ds.reduce((a,b)=>a+b,0)/n;
    const se=Math.sqrt(ds.reduce((s,v)=>s+(v-mean)**2,0)/(n*(n-1)));
    const gain=mean+.22*(opt.estimate-base.estimate)-.62*se-.62;
    if(gain>top){top=gain;best=opt;}
  }
  return best?{...a,cards:best.cards}:a;
}

function rebidState43(R,o,action){
  if(!o.bid || o.bid.seat===o.seat || !o.choices.canPass ||
      R.minBid!==14 || !R.allowFirstFriend || R.allowFirstJokerCall || R.allowLastJoker ||
      o.bid.points<14 || o.bid.points>=19 || (action.type==='bid'&&action.points>=20))return null;
  const live=o.bidHistory.filter(x=>!x.pass), own=live.filter(x=>x.seat===o.seat);
  if(!own.length)return null;
  const all=inspectBidHand(o.hand), nPass=o.passed.filter(Boolean).length;
  const pass=prediction(bid_weights_default.pass,passVector(all,o.bid,nPass))+1;
  const bs=new Map();for(const b of o.choices.bids)if(b.points<20&&(!bs.has(b.suit)||b.points<bs.get(b.suit).points))bs.set(b.suit,b);
  let best=null,margin=-Infinity;
  for(const b of bs.values()){
    if(action.type==='bid'&&(b.suit!==action.suit||b.points!==action.points))continue;
    const nt=b.suit==='N',value=prediction(bid_weights_default[nt?'N':'T'],bidVector(all,b.suit,b.points,o.bid,nPass))*(nt?4:2)-pass;
    if(value>margin){best=b;margin=value;}
  }
  if(!best||best.points<15||margin< -7||margin>22)return null;
  const a=all[best.suit], p=all[o.bid.suit],history=o.bidHistory;
  const rival=live.filter(x=>x.seat===o.bid.seat),other=live.filter(x=>x.seat!==o.seat);
  const sameRival=rival.filter(x=>x.suit===o.bid.suit).length;
  const ra=rival.at(-2), mb=own.at(-1);
  const nt=+(best.suit==='N'),pnt=+(o.bid.suit==='N'),ct=a.master+a.joker;
  const repeat=+(sameRival>=2), enemy=+(p.trumps>=3&&p.ta), no=+(ct===0),pc=all[o.bid.suit].master+all[o.bid.suit].joker;
  const t=best.points-16,pressure=sameRival-1, len=a.trumps-4, str=a.strength-8;
  const x=[margin,t,nt,pnt,ct,a.master,a.joker,no,len,a.ta,a.tk,a.tq,a.trumps*a.ta/4,a.sideTop,a.sideK,a.sideCash,
    a.short,a.voids,a.loose,str,p.trumps,p.ta,p.tk,p.sideTop,pc,p.strength-7,
    pressure,+!!ra&&+(ra.suit!==o.bid.suit),other.filter(x=>x.suit===best.suit).length,
    new Set(other.map(x=>x.seat)).size-1,own.length-1,+(mb.suit!==best.suit),nPass-2,
    best.points-mb.points,history.length-5,+(o.bid.suit===best.suit),t*no,t*(1-a.ta),t*(1-a.sideTop),repeat*no,
    repeat*p.trumps,repeat*a.sideTop,enemy*no,(best.suit===o.bid.suit?1:0)*no,pnt*pc,nt*a.sideTop,nt*ct,nt*t];
  return {x,bid:best,margin};
}
const rebidChipWeights43=[7.93468,0.237535,-0.66278,1.780978,-1.862881,0.004312,-0.386886,0.433654,-1.351342,0.423752,-0.44227,0.718067,0.360682,0.451291,0.325993,-0.055775,-0.238603,-0.008004,0.131912,0.151771,1.106941,-0.272523,-0.844392,-0.533057,-0.35804,-3.056744,0.071189,0.501171,1.294061,1.580947,-0.755644,-1.781686,-0.714865,-0.955625,-0.893815,0.056489,-0.972523,0.567564,-1.073186,0.216565,0.698655,-0.865413,-0.021907,0.278128,-0.135724,0.502721,0.555381,1.827231,-0.322076];
const rebidDropWeights43=rebidChipWeights43;
const rebidParent43=astra_v4_entry_default.selectContractAction;
astra_v4_entry_default.selectContractAction=function(R,o,situation){
  const incumbent=rebidParent43(R,o,situation); if(situation!=="bid")return incumbent;
  const q=rebidState43(R,o,incumbent); if(!q)return incumbent;
  const w=incumbent.type==="bid"?rebidDropWeights43:rebidChipWeights43;
  const edge=q.x.reduce((s,v,k)=>s+v*w[k+1],w[0]);
  if(incumbent.type==="bid"&&edge< -1)return {type:"pass"};
  if(incumbent.type==="pass"&&edge>1.5)return {type:"bid",...q.bid};
  return incumbent;
};

// A one-trick certificate from the declarer's own observation. An unrevealed
// called card can only hurt personal initiative, never the declarer's team.
// No sampled opponent hands and no knowledge of who holds the called card.
function preferOrdinaryTrump44(R,o,base) {
  if (base?.card!=='JK' || o.seat!==o.contract.seat || o.contract.suit==='N') return base;
  const t=o.contract.suit, trick=o.trick, n=o.playedTricks.length+1;
  // A late Joker about to expire has no saved control value. A Joker lead
  // requesting a side suit and a trump lead impose different obligations.
  if (n<2 || n>=10 || n===9 && !R.allowLastJoker || trick[0]?.jokerCall ||
      !trick.length && base.suit!==t) return base;
  const M=t==='S'?'DA':'SA', options=o.choices.plays.filter(p=>p.card[0]===t&&p.card!==M&&!p.jokerCall);
  if (!options.length) return base;
  const ranks=['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const rank=c=>ranks.indexOf(c.slice(1)), lead=trick[0]?.card[0]??t;
  const strength=c=>c===M?100:c==='JK'?90:c[0]===t?50+rank(c):c[0]===lead?20+rank(c):0;
  const top=trick.reduce((b,p)=>!b||strength(p.card)>strength(b.card)?p:b,null);
  const f=o.friendReveal?.kind==='card'?o.friendReveal.playedBy:o.friendReveal?.kind==='first'?o.friendReveal.winner:-1;
  const called=o.call?.kind==='card'?o.call.card:null;
  const publicOrOwn=new Set([...o.hand,...o.discarded,...trick.map(p=>p.card)]);
  const noTrump=new Set();
  for (const h of o.playedTricks) {
    const led=h.cards[0];const s=led.card==='JK'?(led.suit??h.cards[1]?.card[0]):led.card[0];
    for (const p of h.cards) {
      publicOrOwn.add(p.card);
      // An ordinary off-suit card proves void. Mighty and Joker can always
      // break suit, even if the player still has ordinary trumps.
      if (s===t && p.card!=='JK' && p.card!==M && p.card[0]!==t) noTrump.add(p.seat);
    }
  }
  const pending=Array.from({length:4-trick.length},(_,i)=>(o.seat+i+1)%5);
  const enemy=pending.filter(s=>s!==f);
  if (enemy.length && !publicOrOwn.has(M) && called!==M) return base;
  const enemyCanTrump=enemy.some(s=>!noTrump.has(s));
  let ceiling=-1;
  if (enemyCanTrump) for(let i=0;i<ranks.length;i++){
    const c=t+ranks[i];
    if(c!==called && !publicOrOwn.has(c)) ceiling=i;
  }
  const own=new Set(o.hand);
  const possible=options.filter(p=>{
    const x=strength(p.card), ahead=!top || x>strength(top.card);
    // Prefer to preserve both our Joker and our own initiative when possible.
    if (!ahead) return false;
    return rank(p.card)>ceiling;
  }).sort((a,b)=>rank(a.card)-rank(b.card));
  if (!possible.length) {
    // Leave the lead with the publicly identified friend when nobody still
    // to play can beat that friend's trump. A speculative friend is unsafe.
    if (!top || top.seat!==f || top.card[0]!==t || rank(top.card)<=ceiling) return base;
    const lower=options.filter(p=>strength(p.card)<strength(top.card)).sort((a,b)=>rank(a.card)-rank(b.card));
    if (!lower.length) return base;
    // A real reason to take over is a guaranteed run from our own lead.
    // Account for every possible opponent, including those who already
    // followed on this trick, when certifying our *subsequent* winners.
    const allEnemies=[0,1,2,3,4].filter(s=>s!==o.seat&&s!==f);
    const unknown=c=>!publicOrOwn.has(c)&&c!==called;
    const trumps=ranks.filter(r=>unknown(t+r)&&t+r!==M);
    const canRuff=trumps.length>0&&allEnemies.some(s=>!noTrump.has(s));
    const run=!unknown(M) && o.hand.filter(c=>c!=='JK').every(c=>{
      if(c===M) return true;
      if(c[0]!==t&&canRuff)return false;
      return ranks.slice(rank(c)+1).every(r=>c[0]+r===M || !unknown(c[0]+r));
    });
    // Even with a run, the friend can safely keep this lead if our saved
    // Joker is a guaranteed entry on the very next trick: the Mighty and
    // the call card are already accounted for and the Joker is active.
    const caller=t==='C'?'S3':'C3';
    const jokerReentry=publicOrOwn.has(M)&&publicOrOwn.has(caller)&&(n<9||R.allowLastJoker);
    return run&&!jokerReentry?base:lower[0];
  }
  let answer=possible[0], prev=rank(answer.card);
  // Cash the top of a touching sequence of scoring trumps. Its lower honors
  // remain equivalent stoppers and the winner signals control to the friend.
  if(prev>=8) for(let k=prev+1;k<ranks.length&&own.has(t+ranks[k]);k++){
    const hi=possible.find(p=>p.card===t+ranks[k]); if(!hi)break; answer=hi;
  }
  return answer;
}

// Review an ordinary follow when the declarer leads trump toward our called A.
// Uses only the documented S/P observation and returns the original legal entry.
function preferFriendAce44(R, o, base) {
  const line=o.trick, call=o.call, suit=o.contract?.suit, ace=suit+'A';
  if (!line?.length || !call || call.kind!=='card' || call.card!==ace ||
      !suit || suit==='N' || o.seat===o.contract.seat || line[0].seat!==o.contract.seat ||
      line[0].card[0]!==suit || !base || base.card===ace || base.card[0]!==suit) return base;
  // A low incumbent often ducks deliberately to save the only entry. An exposed scoring card, on the other hand, spends a point even when the attempted finesse fails.
  if (!['10','J','Q','K'].includes(base.card.slice(1))) return base;
  const take=o.choices.plays.find(p=>p.card===ace);
  if (!take) return base;
  const ranks=['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const rank=c=>ranks.indexOf(c.slice(1)), mighty=suit==='S'?'DA':'SA';
  const last=o.playedTricks.length===9;
  const active=o.playedTricks.length>0 && (!last||R.allowLastJoker) && !line[0].jokerCall;
  if (line.some(p=>p.card===mighty || (p.card==='JK'&&active))) return base;
  const seen=new Set(o.hand), voidTrump=Array(5).fill(false);
  for(const t of [...o.playedTricks,{cards:line}]){
    const led=t.cards[0], follow=led.card==='JK'?(led.suit??t.cards[1]?.card[0]):led.card[0];
    for(const p of t.cards){
      seen.add(p.card);
      if(follow===suit && p.card!=='JK' && p.card!==mighty && p.card[0]!==suit) voidTrump[p.seat]=true;
    }
  }
  const leader=line[0].seat, pending=[];
  for(let n=1;n<=4-line.length;n++) pending.push((o.seat+n)%5);
  const best=[...line,{seat:o.seat,...base}].reduce((a,p)=>
    p.card[0]===suit && rank(p.card)>rank(a.card)?p:a,line[0]);
  const opposingNow=best.seat!==o.seat && best.seat!==leader;
  let pool=0,after=0;
  // The bidder generally keeps a longer strain. Buried cards remain possible.
  for(let s=0;s<5;s++) if(s!==o.seat&&!voidTrump[s]){
    const w=s===leader?1.55:1; pool+=w;if(pending.includes(s))after+=w;
  }
  const unknownHigher=ranks.filter((r,i)=>i>rank(best.card) && !seen.has(suit+r)).length;
  const risk=opposingNow?1:1-Math.pow(1-after/(pool+.35),unknownHigher);
  if(!(risk>0))return base;
  const trumps=o.hand.filter(c=>c[0]===suit).length;
  const smallLead=rank(line[0].card)<8, points=line.filter(p=>p.card!=='JK'&&rank(p.card)>=8).length;
  // A winner now also reveals the partnership, enabling the next trump lead.
  // A long trump holding retains entries; a short A is more valuable to save.
  const exposedSpecials=Number(!seen.has(mighty))+Number(active&&!seen.has('JK'));
  const threshold=.53 + .075*exposedSpecials*pending.length/3 -
    (smallLead?.14:0) - .035*Math.min(3,Math.max(0,trumps-2)) -
    .04*Math.min(2,points) + (smallLead?0:.10);
  return risk>=threshold ? take : base;
}

const parentPlay44=astra_v4_entry_default.pickCardToPlay;
astra_v4_entry_default.pickCardToPlay=function(R,o){
  const original=parentPlay44(R,o);
  if(o.seat!==o.contract.seat)return preferFriendAce44(R,o,original);
  const handoff=openingAceHandoff45(R,o,original);
  if(handoff!==original)return handoff;
  return preferTrump45(R,o,original,preferOrdinaryTrump44(R,o,original));
};

// After winning the opening lead, invite the as-yet-unrevealed trump Ace to
// take the lead. The declarer knows that the called card is outside. Never
// identify a partner from another player's private cards.
function openingAceHandoff45(R,o,base) {
  const t=o.contract?.suit, ace=t+'A';
  if(!t || t==='N' || o.seat!==o.contract.seat || o.trick.length ||
     o.playedTricks.length!==1 || o.playedTricks[0].winner!==o.seat ||
     o.call?.kind!=='card' || o.call.card!==ace || o.friendReveal ||
     !o.hand.includes('JK') || o.hand.includes(ace) || o.discarded.includes(ace) ||
     o.playedTricks[0].cards.some(p=>p.card===ace))return base;
  // A spot trump signals the handoff without committing a scoring trump.
  // Even the Joker requesting a side suit can postpone this entry.
  let low=null;
  for(const p of o.choices.plays) {
    if(!p.jokerCall && p.card[0]===t && p.card.length===2 && '23456789'.includes(p.card[1]) &&
       (!low || Number(p.card[1])<Number(low.card[1])))low=p;
  }
  if(!low)return base;
  const already=o.choices.plays.find(p=>base&&p.card===base.card&&p.card[0]===t&&
    p.card.length===2&&'23456789'.includes(p.card[1])&&!p.jokerCall&&!base.jokerCall);
  return already??low;
}

// Compare how many consecutive ordinary trump winners each line can lead
// after this trick, and how likely opponents are to still hold trumps.
// Uses the public history, the declarer's own hand and his three discards.
function preferTrump45(R,o,base,offer){
  if(!offer || base.card!=='JK' || offer.card===base.card || o.seat!==o.contract.seat)return offer;
  const t=o.contract.suit, m=t==='S'?'DA':'SA', ranks=['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  if(t==='N'||offer.card[0]!==t)return offer;
  const used=new Set([...o.discarded,...o.trick.map(p=>p.card)]),voidTrump=new Set();
  for(const h of o.playedTricks){
    const lead=h.cards[0],led=lead.card==='JK'?(lead.suit??h.cards[1]?.card[0]):lead.card[0];
    for(const p of h.cards){used.add(p.card);
      if(led===t&&p.card!==m&&p.card!=='JK'&&p.card[0]!==t)voidTrump.add(p.seat);
    }
  }
  const own=new Set(o.hand), trump=o.hand.filter(c=>c[0]===t&&c!==m);
  const hidden=ranks.map(r=>t+r).filter(c=>!used.has(c)&&!own.has(c));
  if(!hidden.length)return offer;
  const led=o.trick[0],follow=led?(led.card==='JK'?led.suit:led.card[0]):t;
  const pending=Array.from({length:4-o.trick.length},(_,i)=>(o.seat+i+1)%5);
  const friend=o.friendReveal?.playedBy??o.friendReveal?.winner??-1;
  // With voids respected, distribute the still-outstanding trump ranks
  // across seats with their publicly known number of places. One trump may
  // leave each pending seat that has to follow this trick. Count the hostile
  // draw rounds that may still be necessary after that.
  const seats=[0,1,2,3,4].filter(s=>s!==o.seat&&!voidTrump.has(s)),room=10-o.playedTricks.length;
  const caps=seats.map(s=>room-Number(o.trick.some(p=>p.seat===s)));
  const bin=(n,k)=>{if(k>n)return 0;let v=1;for(let j=1;j<=k;j++)v=v*(n-j+1)/j;return v;};
  let w=0;const draw=Array(14).fill(0);
  function deal(i,remaining,weight,max){
    if(i===seats.length){if(!remaining){w+=weight;draw[max]+=weight;}return;}
    const s=seats[i],limit=Math.min(caps[i],remaining);
    for(let k=0;k<=limit;k++){const n=k-(follow===t&&pending.includes(s)&&k>0?1:0);
      deal(i+1,remaining-k,weight*bin(caps[i],k),s===friend?max:Math.max(max,n));}
  }
  deal(0,hidden.length,1,0);if(!w)return offer;
  function tops(spent){
    let n=0;
    for(let i=ranks.length-1;i>=0;i--){const c=t+ranks[i];if(used.has(c)||c===spent)continue;
      if(!own.has(c))break;n++;}
    return n;
  }
  const keep=tops('JK'),cash=tops(offer.card);
  const reserve=draw.reduce((acc,mass,len)=>acc+(Math.min(len,keep)-Math.min(len,cash))*mass,0)/w;
  const still=1-draw[0]/w;
  const direct=trump.length, score=c=>ranks.indexOf(c.slice(1));
  // Side-suit aces and promoted kings provide a way to recover the lead.
  // The Mighty always provides one. The called Mighty outside our own hand
  // is a team winner, but cannot be cashed on our own schedule.
  const entries=o.hand.filter(c=>c===m || (c!=='JK'&&c[0]!==t&&
    ranks.slice(score(c)+1).every(r=>used.has(c[0]+r)||c[0]+r===m))).length;
  // The last ordinary trump can be necessary later for a ruff. The Joker
  // can ruff this side trick now without shortening our trump suit.
  if(follow!==t&&direct===1&&still>=.35)return base;
  if(keep>cash && reserve>=.32 && direct>=3 && entries<=1 && score(offer.card)>=10)return base;
  return offer;
}

const mightyFor44Live=t=>t==='S'?'DA':'SA';
const equalContract44Live=(a,b)=>!!a&&!!b&&a.suit===b.suit&&a.points===b.points;

// Review only proposals at 19 or 20. The earlier policy still decides
// whether competing for any of the remaining legal bids is worthwhile.
function profile44Live(R,o,ten,buried,strain) {
  const mighty=mightyFor44Live(strain),own=new Set(ten),gone=new Set(buried);
  let trump=0,high=0,side=0,entries=0;
  for(const s of ['S','H','D','C']){
    const suitRanks=['A','K','Q','J','10','9','8','7','6','5','4','3','2'].map(r=>s+r)
      .filter(c=>c!==mighty&&!gone.has(c));
    let run=0;while(run<suitRanks.length&&own.has(suitRanks[run]))run++;
    if(s===strain){trump=suitRanks.filter(c=>own.has(c)).length;high=run;}
    else{side+=run;entries+=Number(run>0);}
  }
  const specials=+own.has(mighty)+Number(own.has('JK'));
  // With established top trumps, small trumps become entries after the draw;
  // a useful called card may provide one entry. Do not assume the friend
  // owns any additional unobserved master or can cash every low trump.
  const ext=13-trump-buried.filter(c=>c[0]===strain).length;
  const drawAccess=strain==='N'?0:Math.min(trump-high,high>=2?Math.max(0,trump-Math.ceil(ext/3)):
    high===1?Math.max(0,trump-4)*.6:0);
  const partner=(specials<=1&&!gone.has(mighty)&&!gone.has('JK'))?.85:.45;
  const route=side+high+drawAccess+specials+partner;
  const mass=scoreDistribution(retainedFeatures(ten,buried,strain,o.bidHistory,o.seat,R),strain==='N');
  return {route,p19:mass[19]+mass[20],p20:mass[20],entries,trump,high};
}
function highReview44Live(R,o){
  const memo=new Map(),hand=o.hand;
  const candidate=(c,buried)=>{
    const key=c.suit+'/'+(buried?[...buried].sort().join('.'):'auction');let rows=memo.get(key);
    if(!rows){
      if(buried){const gone=new Set(buried);rows=[profile44Live(R,o,hand.filter(z=>!gone.has(z)),buried,c.suit)];}
      else {
        rows=[];const deck=Object.keys(index).concat('JK').filter(z=>!hand.includes(z));
        let seed=0x193f4a;for(const z of [...hand].sort())seed=Math.imul(seed^cardIndex(z),16777619)>>>0;
        const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
        for(let i=0;i<12;i++){
          // Sample a fresh possible pickup without replacement. No actual
          // kitty is available in this phase.
          const pool=deck.slice(),kitty=[];
          for(let j=0;j<3;j++)kitty.push(pool.splice(Math.floor(rand()*pool.length),1)[0]);
          const thirteen=hand.concat(kitty),b=bestBurial(thirteen,shape(thirteen),c.suit).cards;
          rows.push(profile44Live(R,o,thirteen.filter(z=>!b.includes(z)),b,c.suit));
        }
      }
      memo.set(key,rows);
    }
    const target=c.points===20?20:19,routeNeeded=target===20?7.25:5.75,minMass=target===20?.45:.39;
    const probability=rows.reduce((s,v)=>s+(target===20?v.p20:v.p19),0)/rows.length;
    const credible=rows.filter(v=>v.route>=routeNeeded && (c.suit==='N'||v.high>=1||v.entries>=2)).length/rows.length;
    return probability>=minMass && credible>=.5;
  };
  return (c,buried)=>c.points<19||candidate(c,buried);
}
function contract44Live(previous,R,o,situation){
  const proposal=previous(R,o,situation);
  if(situation==='bid'){
    if(proposal.type!=='bid'||proposal.points<19)return proposal;
    const allow=highReview44Live(R,o);
    if(allow(proposal,null))return proposal;
    const bids=o.choices.bids.filter(c=>allow(c,null));
    if(bids.length){
      const alt=previous(R,{...o,choices:{...o.choices,bids}},situation);
      if(alt.type==='pass'&&o.choices.canPass)return alt;
      if(alt.type==='bid'&&bids.some(c=>equalContract44Live(alt,c)))return alt;
    }
    // Official auctions allow passing. If an alternate ruleset forces a bid,
    // return its cheapest permitted choice instead of an illegal pass.
    if(o.choices.canPass)return {type:'pass'};
    const cheapest=[...(bids.length?bids:o.choices.bids)].sort((a,b)=>a.points-b.points)[0];
    return cheapest?{type:'bid',...cheapest}:proposal;
  }
  if(situation!=='discard')return proposal;
  const prior=o.auctionContract??o.bid,final=proposal.contract??prior;
  // An already won contract is binding. An optional new contract must be
  // supported by a control that is actually retained after burial.
  if(!final||final.points<19||equalContract44Live(final,prior))return proposal;
  const allow=highReview44Live(R,o),allowed=a=>{const c=a.contract??prior;
    return equalContract44Live(c,prior)||allow(c,a.cards);};
  if(allowed(proposal))return proposal;
  const contracts=o.choices.contracts.filter(c=>c.points<19||equalContract44Live(c,prior)||
    (!equalContract44Live(c,final)&&allow(c,bestBurial(o.hand,shape(o.hand),c.suit).cards)));
  const decide=contracts=>previous(R,{...o,choices:{...o.choices,contracts}},'discard');
  if(contracts.length){
    const a=decide(contracts);
    if(contracts.some(c=>equalContract44Live(c,a.contract??prior))&&allowed(a))return a;
  }
  const same=o.choices.contracts.find(c=>equalContract44Live(c,prior))??prior;
  const a=decide([same]);return {cards:a.cards,contract:same};
}

const ordinaryRanks441 = ['A','K','Q','J','10','9','8','7','6','5','4','3','2'];

// Rank ordinary cards in the chosen suit, from this seat's perspective.
// Another suit's trump, Joker, or Mighty can still win the trick.
function preferHighestMasterLead(R,o,proposal) {
  if (o.trick.length || proposal.jokerCall || proposal.card === 'JK') return proposal;
  const card = proposal.card, suit = card[0], mighty = o.contract.suit === 'S' ? 'DA' : 'SA';
  if (card === mighty || card.slice(1) === 'A') return proposal;
  const held = new Set(o.hand);
  const best = ordinaryRanks441.map(rank => suit + rank).find(c => c !== mighty && held.has(c));
  if (!best || best === card || !held.has(card)) return proposal;

  const out = new Set(o.seat === o.contract.seat ? o.discarded : []);
  for (const trick of o.playedTricks) for (const p of trick.cards) out.add(p.card);
  for (const rank of ordinaryRanks441) {
    const c = suit + rank;
    if (c === mighty || out.has(c)) continue;
    // An unaccounted higher card breaks the run. This includes the
    // trump ace still with the friend when a low trump leads to them.
    if (!held.has(c)) return proposal;
    if (c === card) return o.choices.plays.find(p => p.card === best && !p.jokerCall) ?? proposal;
  }
  return proposal;
}

function card44Live(R,o,proposal){
  const trump=o.contract.suit;
  if(!o.trick.length && o.seat===o.contract.seat && proposal.jokerCall && trump!=='N' &&
      o.call?.kind==='card' && o.call.card===trump+'A'){
    return o.choices.plays.find(p=>p.card===proposal.card&&!p.jokerCall)??proposal;
  }
  return preferHighestMasterLead(R,o,proposal);
}
const prevContract44Live=astra_v4_entry_default.selectContractAction,prevCard44Live=astra_v4_entry_default.pickCardToPlay;
astra_v4_entry_default.selectContractAction=(R,o,s)=>contract44Live(prevContract44Live,R,o,s);
astra_v4_entry_default.pickCardToPlay=(R,o)=>card44Live(R,o,prevCard44Live(R,o));
