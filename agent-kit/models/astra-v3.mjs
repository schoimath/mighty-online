// ../contract.mjs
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

// ../play-helpers.mjs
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

// ../play.mjs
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

// ../auction-value.mjs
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

// ../auction-weights.mjs
var weights = [-2.83581569, -1.67335227, 0.26610203, 0.16935162, -0.57372315, 0.214234, 0.7444174, 0.52036176, 0.36390433, 0.4546945, 0.30809545, 0.49410938, -0.01000132, 0.13455497];

// ../agent.mjs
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

// contract-features.mjs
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

// contract-weights.mjs
var contract_weights_default = { "T": [10.141207, 10.161173, 10.181267, 10.201455, 10.2217, 4.314868, 2.106055, 0.996835, -0.184233, -1.084569, -1.776999, -2.518275, -3.22751, -3.911714, -4.590682, -5.298113, -5.850453, -6.576068, -7.355809, -7.61854, 0.591269, 0.967672, 0.381375, 0.470833, 1.232082, 0.954773, 0.313627, 0.417763, 0.284519, 0.206858, 1.139263, 0.863409, 0.159333, 0.068908, 0.647568, 0.189133, 0.486762, 1.055978, -0.586061, -0.119307, 0.125766, 0.250152, 0.024528, -0.02282, -0.057421, 0.101959, -0.071604, -0.276515, -0.035944, -1672e-6, 699e-6, -0.119718, -0.0731, -0.08006, 0.076976, -0.026442, 0.070558, 0.049668, 0.075372, 0.1089, 0.018401, 0.202601, 0.110517, 0.130628, 0.139007, 0.079199, -0.010402, -0.063519], "N": [9.771396, 9.783594, 9.795659, 9.807586, 2.831207, 1.29959, 0.605141, -0.457069, -1.303653, -2.060576, -2.90198, -3.627009, -4.325662, -4.968192, -5.587242, -6.12319, -6.77727, -7.476562, -8.152695, -8.354632, 1.323921, 0.951479, -0.101357, 0.759475, 1.445003, 1.186744, 0.654137, 0.276266, 0.640681, 0.146866, 0.175617, 0.455202, 0.36253, 0.112982, 0, 0.609803, -0.016706, -0.055328, 0.012569, -0.0491, 0.044896, -0.325046, 5417e-6, -0.057406, 0.02621, 0.046644, 0.085502, 0.125947, 0.139623, 0.145838, 0.184629, 0.261333, 0, 0.119905, 0.06561, -1728e-6] };

// contract.mjs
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
  if (situation === "discard" && R.scoringVersion === "contract-reward-13-v3") return learnedDiscard(R, observations);
  return baselineContract(R, observations, situation);
}

// play.mjs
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
function projectHand(ctx, deal, move, publicMasks) {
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
    if (local.number === 10) break;
    local.number++;
    trick = [];
    next = rolloutLead(local, hands[won], won, friend2, masks, jokerLive);
  }
  const made = points >= ctx.target;
  const chips = (points - ctx.target + (made ? 2 * (ctx.target - 13) : 0)) * (points === 20 || points <= 10 ? 2 : 1);
  const share = ctx.seat === ctx.declarer ? friend2 === null ? 2 : 1 : 1;
  const sign = attack2(ctx, ctx.seat, friend2) ? 1 : -1;
  return sign * (0.7 * chips * share + points * 0.3);
}
function pickCardToPlay(R, observations) {
  const options = observations.choices.plays;
  if (options.length === 1) return options[0];
  const ctx = prepare(playView(R, observations));
  const exact = ctx.number >= 9;
  const deals = sampleDeals(ctx, publicSeed(ctx), exact ? 24 : 14);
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

// auction.mjs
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

// bid-weights.mjs
var weights2 = [-7.472132, 1.289934, 0.907, 2.281183, 0.609127, 1.097311, 0.36389, 0.883378, 1.372956, 1.937591, 0.871672, 0.977236, 0.996784, 0.585258, 0.210471, 2.0658, -1.970972, -0.156799, 0.039781, -0.665277, -0.625497, 0.135784, -0.825137, 2.29608, 0.262982, 1.101733, -0.494922, 0.039106, 0.250357, -0.952575, 0.311563];

// entry.mjs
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
export {
  entry_default as default
};
