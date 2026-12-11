// bot-weights.js
var playWeights = [4, 2.998321, 1.193999, 2.79045, 6.500123, 1.995346, -1.327415, 3.373078, 1.022866, 3.197962];

// bot-exchange.js
var suits = ["S", "H", "D", "C"];
var rankCost = {
  2: 0,
  3: 0.2,
  4: 0.4,
  5: 0.6,
  6: 0.8,
  7: 1,
  8: 1.2,
  9: 1.4,
  10: 1.6,
  J: 2.2,
  Q: 3.2,
  K: 6.5,
  A: 13
};
var honors = /* @__PURE__ */ new Set(["10", "J", "Q", "K", "A"]);
function selectDiscard(hand, trump, mightyCard) {
  const lengths = suits.map((suit) => hand.filter((card) => card[0] === suit).length);
  const cost = hand.map((card) => {
    if (card === mightyCard || card === "JK") return 150;
    const rank4 = card.slice(1);
    return rankCost[rank4] + (card[0] === trump ? 40 : 0) - (honors.has(rank4) ? 6 : 0);
  });
  let best, bestScore = -Infinity;
  for (let first = 0; first < hand.length - 2; first++) {
    for (let second = first + 1; second < hand.length - 1; second++) {
      for (let third = second + 1; third < hand.length; third++) {
        const cards = [hand[first], hand[second], hand[third]];
        let score = -cost[first] - cost[second] - cost[third];
        for (const [index, suit] of suits.entries()) {
          if (suit === trump || trump === "N") continue;
          const cut = cards.filter((card) => card[0] === suit).length;
          if (!cut) continue;
          const left = lengths[index] - cut;
          if (left === 0) score += 2.2;
          else if (left === 1) score += 0.55;
        }
        if (score > bestScore) {
          bestScore = score;
          best = cards;
        }
      }
    }
  }
  return best;
}

// bot-sampling.js
function sampler(view, history, deck, master, sortHand2) {
  const { seat, hand, discarded, declarer, bid, counts } = view;
  const seen = /* @__PURE__ */ new Set([...hand, ...discarded]);
  const voids = Array.from({ length: 5 }, () => /* @__PURE__ */ new Set());
  const withoutJoker = /* @__PURE__ */ new Set();
  const scores = [0, 0, 0, 0, 0];
  function observe(cards) {
    let lead = null;
    for (const p of cards) {
      seen.add(p.card);
      if (lead && p.card !== "JK" && p.card !== master && p.card[0] !== lead) voids[p.seat].add(lead);
      if (cards[0].jokerCall && p !== cards[0] && p.card !== "JK" && p.card !== master) withoutJoker.add(p.seat);
      if (!lead) lead = p.card === "JK" ? p.suit : p.card[0];
    }
  }
  for (const t of history) {
    observe(t.cards);
    scores[t.winner] += t.points;
  }
  observe(view.trick);
  const unknown = deck.filter((card) => !seen.has(card));
  const spaces = counts.map((count, s) => s === seat ? 0 : count);
  spaces.push(seat === declarer ? 0 : 3);
  if (unknown.length !== spaces.reduce((a, b) => a + b, 0)) return null;
  const candidates = unknown.map((card) => {
    const destinations = [];
    for (let to = 0; to < 6; to++) {
      if (!spaces[to] || to < 5 && voids[to].has(card[0]) || card === "JK" && withoutJoker.has(to)) continue;
      let likelihood = 1;
      if (to === declarer && card[0] === bid.suit) likelihood = 1.65;
      if (to === 5 && (card === master || card === "JK" || card[0] === bid.suit)) likelihood = 0.12;
      if (view.call?.card === card && (to === 5 || to === declarer)) likelihood *= 0.06;
      destinations.push({ to, likelihood });
    }
    return { card, destinations };
  });
  let seed = 2166136261;
  for (const card of seen) for (const ch of card) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  seed ^= (view.seat + 1) * 17 + view.trickNo;
  function random() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  return () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const open = spaces.slice(), hands = Array.from({ length: 6 }, () => []);
      hands[seat] = hand;
      const ordered = candidates.map((entry) => ({ entry, tie: random() })).sort((a, b) => a.entry.destinations.length - b.entry.destinations.length || a.tie - b.tie);
      let valid = true;
      for (const { entry: { card, destinations } } of ordered) {
        let total = 0;
        for (const { to, likelihood } of destinations) total += open[to] * likelihood;
        if (!total) {
          valid = false;
          break;
        }
        let draw = random() * total;
        for (const { to, likelihood } of destinations) {
          draw -= open[to] * likelihood;
          if (draw < 0) {
            hands[to].push(card);
            open[to]--;
            break;
          }
        }
      }
      if (!valid) continue;
      let friend = view.friend;
      if (!view.friendKnown && view.call?.kind === "card") {
        const holder = hands.findIndex((cards) => cards.includes(view.call.card));
        friend = holder < 0 || holder === 5 || holder === declarer ? null : holder;
      }
      for (let other = 0; other < 5; other++) if (other !== seat) sortHand2(hands[other]);
      return { hands: hands.slice(0, 5), discarded: seat === declarer ? discarded : hands[5], scores, friend };
    }
    return null;
  };
}

// engine.js
var SUITS = ["S", "H", "D", "C"];
var RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
var DECK = [...SUITS.flatMap((suit) => RANKS.map((rank4) => suit + rank4)), "JK"];
var CONTRACTS = Array.from(
  { length: 8 },
  (_, index) => [...SUITS, "N"].map((suit) => ({ points: 13 + index, suit }))
).flat();
var SEATS = 5;
var DEFAULT_RULES = Object.freeze({
  minBid: 14,
  allowFirstFriend: true,
  allowFirstJokerCall: false,
  allowLastJoker: false
});
var LEGACY_RULES = Object.freeze({ ...DEFAULT_RULES, minBid: 13 });
var gameRules = (state) => state.rules ? { ...DEFAULT_RULES, ...state.rules } : LEGACY_RULES;
var nextSeat = (seat) => (seat + 1) % SEATS;
var mighty = (trump) => trump === "S" ? "DA" : "SA";
var caller = (trump) => trump === "C" ? "S3" : "C3";
var rank = (card) => card === "JK" ? -1 : RANKS.indexOf(card.slice(1));
var point = (card) => Number(rank(card) >= RANKS.indexOf("10"));
var pointsIn = (cards) => cards.reduce((sum, card) => sum + point(card), 0);
function sortHand(cards) {
  return cards.sort((a, b) => {
    if (a === "JK") return 1;
    if (b === "JK") return -1;
    return SUITS.indexOf(a[0]) - SUITS.indexOf(b[0]) || rank(b) - rank(a);
  });
}
function leadSuit(trick) {
  if (trick[0]?.card === "JK") return trick[0].suit || trick[1]?.card[0];
  return trick[0]?.card[0];
}
function jokerActive(state, trick = state.trick) {
  return state.trickNo > 1 && (state.trickNo < 10 || gameRules(state).allowLastJoker) && !trick[0]?.jokerCall;
}
function strength(card, trump, trick, activeJoker) {
  if (card === mighty(trump)) return 100;
  if (card === "JK") return activeJoker ? 90 : -1;
  if (card[0] === trump) return 50 + rank(card);
  if (card[0] === leadSuit(trick)) return 20 + rank(card);
  return 0;
}
function winningPlay(state, trick = state.trick) {
  const trump = state.bid.suit;
  const activeJoker = jokerActive(state, trick);
  return trick.reduce(
    (best, play) => strength(play.card, trump, trick, activeJoker) > strength(best.card, trump, trick, activeJoker) ? play : best
  );
}
function legalPlays(state, hand) {
  const trump = state.bid.suit;
  const { trick, trickNo } = state;
  let cards = hand;
  if (!trick.length) {
    if (trickNo === 1 && hand.some((card) => card[0] !== trump)) {
      cards = hand.filter((card) => card[0] !== trump);
    }
    return cards.flatMap((card) => {
      if (card === "JK" && jokerActive(state)) {
        return SUITS.map((suit) => ({ card, suit }));
      }
      if (card === caller(trump) && (trickNo > 1 || gameRules(state).allowFirstJokerCall)) {
        return [{ card }, { card, jokerCall: true }];
      }
      return [{ card }];
    });
  }
  if (trick[0].jokerCall && hand.includes("JK")) {
    cards = hand.filter((card) => card === "JK" || card === mighty(trump));
  } else {
    const follow = leadSuit(trick);
    if (follow && hand.some((card) => card[0] === follow)) {
      cards = hand.filter((card) => card[0] === follow || card === mighty(trump) || card === "JK");
    }
  }
  return cards.map((card) => ({ card }));
}
function selfRole(state, seat) {
  if (seat === state.declarer) return "declarer";
  if (!state.call || state.call.kind === "first" && !state.friendKnown) return "unknown";
  return seat === state.friend ? "friend" : "opposition";
}
function finishTrick(state) {
  const winner = winningPlay(state).seat;
  const scoringCards = state.trick.map((play) => play.card).filter(point);
  const points = scoringCards.length;
  state.captured[winner].push(...scoringCards);
  state.scores[winner] += points;
  state.lastTrick = { cards: state.trick, winner, points, number: state.trickNo };
  state.playedTricks?.push(state.lastTrick);
  state.trick = [];
  if (state.call.kind === "first" && state.trickNo === 1) {
    state.friend = winner === state.declarer ? null : winner;
    state.friendKnown = true;
  }
  if (state.trickNo < 10) {
    state.turn = winner;
    state.trickNo++;
    return;
  }
  state.phase = "result";
  state.turn = null;
  state.friendKnown = true;
  state.scores[state.declarer] += pointsIn(state.discarded);
  const attack = state.scores[state.declarer] + (state.friend === null ? 0 : state.scores[state.friend]);
  state.result = {
    won: attack >= state.bid.points,
    points: attack,
    target: state.bid.points,
    declarer: state.declarer,
    friend: state.friend
  };
}
function placeCard(state, seat, play) {
  state.hands[seat] = state.hands[seat].filter((card) => card !== play.card);
  state.trick.push({ seat, ...play });
  if (state.call.kind === "card" && play.card === state.call.card) state.friendKnown = true;
  if (state.trick.length === SEATS) finishTrick(state);
  else state.turn = nextSeat(seat);
}
function preferredSuit(hand) {
  const value = (suit) => hand.reduce((sum, card) => sum + (card[0] === suit ? 1 + rank(card) / 16 : 0), 0);
  return [...SUITS].sort((a, b) => value(b) - value(a))[0];
}
function keepValue(card, trump) {
  if (card === mighty(trump)) return 100;
  if (card === "JK") return 90;
  return rank(card) + (card[0] === trump ? 22 : 0);
}
function baselinePlay(view) {
  const { hand, choices, bid, trick, trickNo, seat } = view;
  const trump = bid.suit;
  const options = choices.plays;
  if (!trick.length) {
    const favoredSuit = preferredSuit(hand);
    const leadValue = (p) => {
      if (p.card === "JK") {
        if (!jokerActive(view)) return -100;
        return (trickNo >= 8 ? 50 : 6) + Number(p.suit === favoredSuit);
      }
      if (p.card === mighty(trump)) return trickNo < 8 ? 1 : 30;
      if (p.jokerCall && !hand.includes("JK") && view.call?.card !== "JK") return 18;
      return rank(p.card) + Number(p.card[0] === favoredSuit) + (p.card.endsWith("A") ? 3 : 0);
    };
    return options.reduce((best, p) => leadValue(p) > leadValue(best) ? p : best);
  }
  const bestSeat = winningPlay(view).seat;
  const isAlly = view.selfRole === "friend" ? bestSeat === view.declarer : view.selfRole === "declarer" ? bestSeat === view.friend : view.friendKnown && bestSeat !== view.declarer && bestSeat !== view.friend;
  const followValue = (p) => {
    const after = [...trick, { seat, ...p }];
    const takesTrick = winningPlay(view, after).seat === seat;
    const cost = keepValue(p.card, trump) / 10;
    if (p.card === "JK" && !jokerActive(view)) return -2;
    if (isAlly) return (takesTrick ? -3 : 0) + point(p.card) * 6 - cost;
    const pointsAtStake = pointsIn(after.map((play) => play.card));
    return (takesTrick ? 3 + pointsAtStake * 2 : -point(p.card) * 4) - cost;
  };
  return options.reduce((best, p) => followValue(p) > followValue(best) ? p : best);
}
function allyChance(view, seat) {
  if (seat === view.seat) return 1;
  if (view.selfRole === "friend") return Number(seat === view.declarer);
  if (view.selfRole === "declarer") return view.friendKnown ? Number(seat === view.friend) : 0.25;
  if (seat === view.declarer || seat === view.friend) return 0;
  return view.friendKnown ? 1 : 2 / 3;
}
function ratedPlays(view, weights = playWeights) {
  const options = view.choices.plays;
  const { trick, trickNo, hand } = view;
  const trump = view.bid.suit, master = mighty(trump);
  const known = /* @__PURE__ */ new Set([...hand, ...view.discarded, ...trick.map((p) => p.card), ...(view.captured || []).flat()]);
  for (const previous of view.playedTricks || []) for (const play of previous.cards) known.add(play.card);
  for (const play of view.lastTrick?.cards || []) known.add(play.card);
  if (view.lastTrick?.finalPlay) known.add(view.lastTrick.finalPlay.card);
  const unseen = DECK.filter((card) => !known.has(card));
  const handSize = 11 - trickNo;
  const holding = handSize / Math.max(unseen.length, handSize);
  const later = 4 - trick.length;
  const attack = view.selfRole === "declarer" || view.selfRole === "friend";
  const inTrick = pointsIn(trick.map((p) => p.card));
  const suitsInHand = Object.fromEntries(SUITS.map((s) => [s, hand.filter((c) => c[0] === s).length]));
  function teamWinChance(move) {
    const after = [...trick, { seat: view.seat, ...move }];
    const winner = winningPlay(view, after);
    let chance = allyChance(view, winner.seat);
    if (!later || winner.card === master) return chance;
    const active = jokerActive(view, after), lead = leadSuit(after);
    const best = strength(winner.card, trump, after, active);
    let specials = 0, higherSuit = 0, higherTrump = 0, inSuit = 0;
    for (const card of unseen) {
      if (card[0] === lead) inSuit++;
      if (strength(card, trump, after, active) <= best) continue;
      if (card === master || card === "JK") specials++;
      else if (card[0] === lead) higherSuit++;
      else if (card[0] === trump) higherTrump++;
    }
    const voidChance = Math.pow(1 - inSuit / Math.max(1, unseen.length), handSize);
    const beaten = 1 - Math.pow(1 - holding, specials + higherSuit) * (1 - voidChance * (1 - Math.pow(1 - holding, higherTrump)));
    for (let offset = 1; offset <= later; offset++) {
      const ally = allyChance(view, (view.seat + offset) % SEATS);
      chance += (ally - chance) * beaten;
    }
    return chance;
  }
  const rated = [];
  for (const move of options) {
    const card = move.card, suit = card[0], honor = point(card);
    const chance = teamWinChance(move);
    const isTrump = suit === trump, isMighty = card === master, isJoker2 = card === "JK";
    const reserve = Math.max(0, rank(card)) / 12;
    const length = suitsInHand[suit] || 0;
    const active = jokerActive(view);
    const features = [
      (chance - 0.5) * (1 + inTrick + honor + 0.3 * later),
      (chance - 0.5) * honor,
      -reserve * handSize / 10,
      -Number(isTrump) * handSize / 10,
      -Number(isMighty) * handSize / 10,
      -Number(isJoker2 && active) * Math.max(0, (view.rules.allowLastJoker ? 10 : 9) - trickNo) / 8,
      Number(!trick.length && isTrump) * (attack ? 1 : -1),
      Number(!trick.length && move.jokerCall === true && !hand.includes("JK") && view.call?.card !== "JK"),
      Number(suit !== trump && length === 1 && !isMighty && !isJoker2),
      move.suit ? suitsInHand[move.suit] / 5 : 0
    ];
    let value = 0;
    for (let i = 0; i < features.length; i++) value += features[i] * weights[i];
    rated.push({ move, value });
  }
  return rated.sort((a, b) => b.value - a.value);
}
function policyPlay(view, weights = playWeights) {
  return view.choices.plays.length === 1 ? view.choices.plays[0] : ratedPlays(view, weights)[0].move;
}
function simulateEnd(view, sample, move) {
  const round = {
    phase: "play",
    rules: view.rules,
    turn: view.seat,
    declarer: view.declarer,
    friend: sample.friend,
    friendKnown: view.friendKnown,
    call: view.call,
    bid: view.bid,
    trickNo: view.trickNo,
    trick: view.trick.slice(),
    scores: sample.scores.slice(),
    hands: sample.hands.slice(),
    discarded: sample.discarded,
    captured: Array.from({ length: 5 }, () => [])
  };
  placeCard(round, round.turn, move);
  while (round.phase === "play") {
    const seat = round.turn, hand = round.hands[seat];
    const plays = legalPlays(round, hand);
    const next = plays.length === 1 ? plays[0] : baselinePlay({
      seat,
      hand,
      bid: round.bid,
      trick: round.trick,
      trickNo: round.trickNo,
      rules: round.rules,
      call: round.call,
      declarer: round.declarer,
      friendKnown: round.friendKnown,
      friend: round.friendKnown ? round.friend : null,
      selfRole: selfRole(round, seat),
      choices: { plays }
    });
    placeCard(round, seat, next);
  }
  const attack = view.seat === round.declarer || view.seat === round.friend;
  return (attack ? round.result.points : 20 - round.result.points) + 3 * Number(attack === round.result.won);
}
function searchPlay(view, weights = playWeights) {
  if (view.choices.plays.length === 1) return view.choices.plays[0];
  const ranked = ratedPlays(view, weights);
  const draw = sampler(view, view.playedTricks || [], DECK, mighty(view.bid.suit), sortHand);
  if (!draw) return ranked[0].move;
  const candidates = ranked.slice(0, 5);
  const original = baselinePlay(view);
  if (!candidates.some((c) => c.move === original)) candidates.push(ranked.find((c) => c.move === original));
  for (const c of candidates) c.sum = 0;
  let samples = 0;
  for (let i = 0; i < 18; i++) {
    const sample = draw();
    if (!sample) continue;
    samples++;
    for (const c of candidates) c.sum += simulateEnd(view, sample, c.move);
  }
  return candidates.reduce((best, c) => c.sum + 0.12 * samples * c.value > best.sum + 0.12 * samples * best.value ? c : best).move;
}
function botDecision(view, playPolicy = searchPlay, discardPolicy = selectDiscard) {
  if (view.phase === "bid") {
    const suit = preferredSuit(view.hand);
    const strong = view.hand.filter((card) => card === mighty(suit) || card === "JK" || rank(card) >= 11).length;
    const length = view.hand.filter((card) => card[0] === suit).length;
    const ceiling = Math.min(20, 10 + strong + Math.max(0, length - 2));
    const openAtFloor = !view.bid && view.dealNo > 1 && ceiling >= 15;
    const bid = view.choices.bids.find((b) => b.suit === suit && (b.points <= ceiling || openAtFloor));
    return bid ? { type: "bid", ...bid } : { type: "pass" };
  }
  if (view.phase === "discard") {
    const cards = discardPolicy(view.hand, view.bid.suit, mighty(view.bid.suit));
    return { type: "discard", cards };
  }
  if (view.phase === "friend") {
    const candidates = [mighty(view.bid.suit), "JK", view.bid.suit + "A", ...SUITS.map((s) => s + "A")];
    if (!view.rules.allowFirstFriend) candidates.push(...SUITS.map((s) => s + "K"));
    const card = candidates.find((c) => DECK.includes(c) && !view.hand.includes(c) && !view.discarded.includes(c));
    return card ? { type: "friend", kind: "card", card } : { type: "friend", kind: view.rules.allowFirstFriend ? "first" : "none" };
  }
  if (view.phase === "play") return { type: "play", ...playPolicy(view) };
  throw new Error("이번 판이 끝났습니다.");
}

// lab/partnership-policy.js
function knownTeammate(view, seat) {
  if (view.selfRole === "friend") return seat === view.declarer;
  if (!view.friendKnown) return false;
  if (view.selfRole === "declarer") return seat === view.friend;
  return view.selfRole === "opposition" && seat !== view.declarer && seat !== view.friend;
}
function partnerIsSafe(view, winner) {
  const { trick, bid } = view;
  const opponents = [];
  for (let offset = 1; offset < 5 - trick.length; offset++) {
    const seat = (view.seat + offset) % 5;
    if (!knownTeammate(view, seat)) opponents.push(seat);
  }
  if (!opponents.length || winner.card === "JK" && jokerActive(view)) return true;
  if (!leadSuit(trick)) return false;
  const active = jokerActive(view);
  const current = strength(winner.card, bid.suit, trick, active);
  const beatsPartner = (card) => strength(card, bid.suit, trick, active) > current;
  const seen = /* @__PURE__ */ new Set([...view.hand, ...view.discarded, ...trick.map((p) => p.card)]);
  for (const past of view.playedTricks ?? []) for (const p of past.cards) seen.add(p.card);
  if (!DECK.some((c) => !seen.has(c) && beatsPartner(c))) return true;
  const draw = sampler(view, view.playedTricks ?? [], DECK, mighty(bid.suit), (hand) => hand);
  if (!draw) return false;
  const trials = 20;
  const points = pointsIn(trick.map((p) => p.card));
  const tolerated = points >= 3 ? 2 : 5;
  let valid = 0, threatened = 0;
  for (let i = 0; i < trials; i++) {
    const sample = draw();
    if (!sample) continue;
    valid++;
    if (opponents.some((seat) => legalPlays(view, sample.hands[seat]).some((p) => beatsPartner(p.card)))) {
      if (++threatened > tolerated) return false;
    }
  }
  return valid >= trials / 2 && threatened / valid <= tolerated / trials;
}
function protectPartner(view) {
  if (view.phase !== "play" || !view.trick.length) return view;
  const master = mighty(view.bid.suit), options = view.choices.plays;
  if (!options.some((p) => p.card === master) || !options.some((p) => p.card !== master && p.card !== "JK")) return view;
  const winner = winningPlay(view);
  if (!knownTeammate(view, winner.seat) || !partnerIsSafe(view, winner)) return view;
  const plays = options.filter((p) => p.card !== master);
  return { ...view, choices: { ...view.choices, plays } };
}

// table-joker.js
var isJoker = (move) => move.card === "JK";
function jokerWasPlayed(view) {
  return view.trick.some(isJoker) || view.lastTrick?.finalPlay?.card === "JK" || Boolean(view.lastTrick?.cards?.some(isJoker) || view.playedTricks?.some((trick) => trick.cards.some(isJoker)));
}
function withJokerStatus(view, jokerPlayed = view.jokerPlayed ?? jokerWasPlayed(view)) {
  const { choices } = view;
  if (jokerPlayed && choices.plays.some((move) => move.jokerCall)) {
    return { ...view, jokerPlayed, choices: { ...choices, plays: choices.plays.filter((move) => !move.jokerCall) } };
  }
  return view.jokerPlayed === jokerPlayed ? view : { ...view, jokerPlayed };
}

// engine.js?v=1.1.20261129002331
var SUITS2 = ["S", "H", "D", "C"];
var RANKS2 = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
var DECK2 = [...SUITS2.flatMap((suit) => RANKS2.map((rank4) => suit + rank4)), "JK"];
var CONTRACTS2 = Array.from(
  { length: 8 },
  (_, index) => [...SUITS2, "N"].map((suit) => ({ points: 13 + index, suit }))
).flat();
var DEFAULT_RULES2 = Object.freeze({
  minBid: 14,
  allowFirstFriend: true,
  allowFirstJokerCall: false,
  allowLastJoker: false
});
var LEGACY_RULES2 = Object.freeze({ ...DEFAULT_RULES2, minBid: 13 });
var rank2 = (card) => card === "JK" ? -1 : RANKS2.indexOf(card.slice(1));
var point2 = (card) => Number(rank2(card) >= RANKS2.indexOf("10"));

// agent-kit/play-history.js?v=1.1.20261129002331
function getPublicFriendSeat({ contract, friendReveal }) {
  const seat = friendReveal?.kind === "first" ? friendReveal.winner : friendReveal?.playedBy;
  return seat == null || seat === contract.seat ? null : seat;
}
function getOwnRole(observations) {
  const { seat, contract, call, friendReveal, hand } = observations;
  if (seat === contract.seat) return "declarer";
  if (friendReveal) return seat === getPublicFriendSeat(observations) ? "friend" : "opposition";
  if (call.kind === "first") return "unknown";
  return call.kind === "card" && hand.includes(call.card) ? "friend" : "opposition";
}

// table-tactics.js?v=1.1.20261129002331
function protectCalledJoker(view) {
  if (view.phase !== "play" || view.seat !== view.declarer || view.call?.kind !== "card" || view.call.card !== "JK") return view;
  const { plays } = view.choices;
  if (!plays.some((move) => move.jokerCall)) return view;
  return { ...view, choices: { ...view.choices, plays: plays.filter((move) => !move.jokerCall) } };
}
function conserveOpeningJoker(view) {
  if (view.phase !== "play" || view.trickNo !== 1 || view.trick[0]?.jokerCall) return view;
  const { plays } = view.choices;
  if (!plays.some((move) => move.card === "JK")) return view;
  const alternatives = plays.filter((move) => move.card !== "JK");
  if (!alternatives.length) return view;
  if (view.trick.length && alternatives.every((move) => move.card === mighty(view.bid.suit))) return view;
  return { ...view, choices: { ...view.choices, plays: alternatives } };
}
function conserveMightyOnTrumpAce(view) {
  if (view.phase !== "play" || view.selfRole !== "friend" || view.trickNo >= 9) return view;
  const master = mighty(view.bid.suit);
  const lead = view.trick[0];
  if (view.call?.kind !== "card" || view.call.card !== master || lead?.seat !== view.declarer || lead.card !== view.bid.suit + "A") return view;
  if (winningPlay(view).seat !== view.declarer) return view;
  const { plays } = view.choices;
  if (!plays.some((move) => move.card === master)) return view;
  const ordinary = plays.filter((move) => move.card !== master && move.card !== "JK");
  if (!ordinary.length) return view;
  const jokerCouldFollow = view.trick.length < 4 && jokerActive(view) && !view.hand.includes("JK") && !view.playedTricks?.some((trick) => trick.cards.some((move) => move.card === "JK"));
  if (jokerCouldFollow) {
    const defensePoints = view.scores.reduce((sum, points, seat) => seat === view.declarer || seat === view.seat ? sum : sum + points, 0);
    const exposed = pointsIn(view.trick.map((move) => move.card)) + Number(ordinary.every((move) => pointsIn([move.card]) > 0));
    if (exposed >= 3 || defensePoints + exposed > 20 - view.bid.points) return view;
  }
  return { ...view, choices: { ...view.choices, plays: ordinary } };
}

// table-trump-lead.js
function preferTrumpLead(view, action) {
  if (action.type !== "play" || view.selfRole !== "declarer" || view.trick.length || view.trickNo === 1 || view.bid.suit === "N") return action;
  const trump = view.bid.suit, master = mighty(trump);
  if (action.card[0] === trump || action.card === master || action.card === "JK" || action.jokerCall) return action;
  const ownTrumps = view.hand.filter((card) => card[0] === trump);
  if (ownTrumps.length < 4) return action;
  const history = view.playedTricks ?? [];
  if (history.length !== view.trickNo - 1 || history.some((trick) => trick.cards.length !== 5)) return action;
  const gone = new Set(view.discarded);
  const voidInTrump = /* @__PURE__ */ new Set();
  const side = action.card[0];
  let friendRuffedSide = false;
  for (const trick of history) {
    const suit = leadSuit(trick.cards);
    for (const { seat, card } of trick.cards) {
      gone.add(card);
      if (suit === trump && card[0] !== trump && card !== "JK" && card !== master) voidInTrump.add(seat);
      if (view.friendKnown && seat === view.friend && trick.winner === seat && suit === side && card[0] === trump) friendRuffedSide = true;
    }
  }
  const remaining = DECK.filter((card) => !gone.has(card));
  const liveTrumps = remaining.filter((card) => card[0] === trump);
  if (!liveTrumps.slice(-3).every((card) => ownTrumps.includes(card))) return action;
  const friendCard = view.call?.kind === "card" ? view.call.card : null;
  const outside = liveTrumps.filter((card) => !ownTrumps.includes(card) && card !== friendCard);
  const canHoldTrump = (seat) => seat !== view.seat && seat !== view.friend && !voidInTrump.has(seat);
  if (outside.length < 2 || !view.counts.some((count, seat) => count && canHoldTrump(seat))) return action;
  if ([master, "JK"].some((card) => !gone.has(card) && !view.hand.includes(card) && card !== friendCard)) return action;
  if (!view.friendKnown && friendCard && (friendCard[0] === side || friendCard === "JK" && view.choices.plays.some((p) => p.card === action.card && p.jokerCall))) return action;
  if (friendRuffedSide && !voidInTrump.has(view.friend)) return action;
  const highSide = remaining.filter((card) => card[0] === side && card !== master).at(-1);
  if (action.card === highSide && !history.some((trick) => leadSuit(trick.cards) === side)) return action;
  const draw = view.choices.plays.find((play) => play.card === liveTrumps.at(-1));
  return draw ? { type: "play", ...draw } : action;
}

// bot-setting.js
function shouldDeclareSetting(view) {
  if (view.phase !== "play" || view.turn !== view.seat || view.declarer !== view.seat || view.trick.length || view.trickNo >= 10 || view.hand.length < 2 || view.settingAwaitingFriend) return false;
  const trump = view.bid.suit;
  const seen = /* @__PURE__ */ new Set([...view.hand, ...view.discarded]);
  for (const trick of view.playedTricks ?? []) {
    for (const { card } of trick.cards) seen.add(card);
  }
  const unseen = DECK.filter((card) => !seen.has(card));
  if (unseen.includes(mighty(trump))) return false;
  const ordinary = unseen.filter((card) => card !== "JK");
  const possibleTrumps = ordinary.filter((card) => card[0] === trump).length;
  const failed = /* @__PURE__ */ new Set();
  function prove(remaining, maxTrumps, opposingJoker) {
    if (!remaining) return true;
    const key = (remaining * 11 + maxTrumps) * 2 + Number(opposingJoker);
    if (failed.has(key)) return false;
    const hand = view.hand.filter((card, i) => remaining & 1 << i);
    const state = { bid: view.bid, rules: view.rules, trickNo: view.trickNo + view.hand.length - hand.length, trick: [] };
    for (const move of legalPlays(state, hand)) {
      if (move.jokerCall && !opposingJoker) continue;
      const trick = [move];
      const active = jokerActive(state, trick);
      if (move.card === "JK" && !active) continue;
      const value = strength(move.card, trump, trick, active);
      if (opposingJoker && strength("JK", trump, trick, active) > value) continue;
      if (ordinary.some((card) => (maxTrumps || card[0] !== trump) && strength(card, trump, trick, active) > value)) continue;
      const drawsTrump = leadSuit(trick) === trump && !opposingJoker;
      const nextMax = drawsTrump ? Math.max(0, maxTrumps - 1) : maxTrumps;
      const next = remaining ^ 1 << view.hand.indexOf(move.card);
      if (prove(next, nextMax, opposingJoker && !move.jokerCall)) return true;
    }
    failed.add(key);
    return false;
  }
  return prove((1 << view.hand.length) - 1, Math.min(view.hand.length, possibleTrumps), unseen.includes("JK"));
}

// table-side-ace.js?v=1.1.20261129002331
function entryFor(view, target, unseen, trumpsOut) {
  const suit = target[0];
  const outside = unseen.filter((card) => card[0] === suit);
  if (outside.at(-1) !== target) return null;
  const own = DECK.filter((card) => card[0] === suit && view.hand.includes(card));
  if (!own.length || DECK.indexOf(own[0]) >= DECK.indexOf(target)) return null;
  if (suit !== view.bid.suit && trumpsOut && outside.length < 8) return null;
  return { target, card: own[0], outside: outside.length, length: own.length };
}
function preferSideAcePlan(view, action) {
  if (view.seat !== view.declarer || !view.bid || view.bid.suit === "N") return action;
  const calling = view.phase === "friend" && action.type === "friend";
  const leading = view.phase === "play" && action.type === "play" && !view.trick.length && !view.friendKnown && view.call?.kind === "card";
  if (!calling && !leading) return action;
  const trump = view.bid.suit, master = mighty(trump);
  if (leading && (view.call.card === master || view.call.card === "JK")) return action;
  const history = view.playedTricks ?? [];
  if (history.length !== view.trickNo - 1) return action;
  const owned = new Set(view.hand), known = /* @__PURE__ */ new Set([...owned, ...view.discarded]);
  for (const trick of history) {
    for (const play of trick.cards) {
      known.add(play.card);
      if (play.seat === view.seat) owned.add(play.card);
    }
  }
  if (![master, "JK", trump + "A"].every((card) => owned.has(card))) return action;
  const unseen = DECK.filter((card) => !known.has(card));
  const trumpsOut = unseen.some((card) => card[0] === trump);
  if (calling) {
    if (view.choices.friends.some((call) => call.kind === "none") && shouldDeclareSetting({ ...view, phase: "play" })) {
      return { type: "friend", kind: "none" };
    }
    const allowed = new Set(view.choices.friends.filter((call) => call.kind === "card").map((call) => call.card));
    const entries = ["S", "H", "D", "C"].map((suit) => unseen.filter((card) => card[0] === suit).at(-1)).filter((card) => allowed.has(card)).map((card) => entryFor(view, card, unseen, trumpsOut)).filter(Boolean);
    const priority = (entry2) => {
      if (["K", "Q"].includes(entry2.card.slice(1))) return 3;
      if (entry2.target[0] === trump) return 1;
      return entry2.target.endsWith("A") ? 0 : 2;
    };
    entries.sort((a, b) => priority(a) - priority(b) || b.outside - a.outside || a.length - b.length || Number(b.target === action.card) - Number(a.target === action.card));
    if (entries.length) return { type: "friend", kind: "card", card: entries[0].target };
    return view.choices.friends.some((call) => call.kind === "none") ? { type: "friend", kind: "none" } : action;
  }
  if (view.call.card[0] !== trump && view.trickNo > 1 && trumpsOut) return action;
  const entry = entryFor(view, view.call.card, unseen, trumpsOut);
  const move = entry && view.choices.plays.find((play) => play.card === entry.card && !play.jokerCall);
  return move ? { type: "play", ...move } : action;
}

// table-friend-play.js?v=1.1.20261129002331
var rank3 = (card) => DECK.indexOf(card) % 13;
var rankAbove = (higher, lower, master) => higher !== master && higher[0] === lower[0] && rank3(higher) > rank3(lower);
function offersCalledAce(view, lead, master) {
  const ace = view.call?.card;
  return view.call?.kind === "card" && ace?.endsWith("A") && ace !== master && ace[0] !== view.bid.suit && lead?.seat === view.declarer && lead.card[0] === ace[0] && !pointsIn([lead.card]) && !lead.jokerCall;
}
function returnTrump(view, action, master) {
  const trump = view.bid.suit;
  if (view.trickNo !== 2 || trump === "N" || action.card[0] === trump || action.card === master || action.card === "JK" || action.jokerCall) return action;
  const last = view.playedTricks?.[0];
  if (last?.winner !== view.seat || !offersCalledAce(view, last.cards[0], master) || !last.cards.some((p) => p.seat === view.seat && p.card === view.call.card)) return action;
  const seen = /* @__PURE__ */ new Set([...view.hand, ...last.cards.map((p) => p.card)]);
  if (!DECK.some((card) => !seen.has(card) && rankAbove(card, action.card, master))) return action;
  const low = view.choices.plays.filter((p) => p.card[0] === trump && !pointsIn([p.card])).sort((a, b) => rank3(a.card) - rank3(b.card))[0];
  return low ? { type: "play", ...low } : action;
}
function coordinateFriendPlay(view, action) {
  if (action.type !== "play" || view.selfRole !== "friend" || view.choices.plays.length < 2) return action;
  const { trick, bid, hand } = view;
  const master = mighty(bid.suit);
  if (!trick.length) return returnTrump(view, action, master);
  const leader = trick[0], winner = winningPlay(view), active = jokerActive(view);
  const power = (card) => strength(card, bid.suit, trick, active);
  if (view.trickNo === 1 && !view.friendKnown && offersCalledAce(view, leader, master) && power(winner.card) < power(view.call.card) && !(action.card[0] === view.call.card[0] && power(action.card) > power(winner.card) && trick.length === 4)) {
    const ace = view.choices.plays.find((p) => p.card === view.call.card);
    if (ace) return { type: "play", ...ace };
  }
  if (winner.seat !== view.declarer || !leadSuit(trick)) return action;
  const seen = /* @__PURE__ */ new Set([...hand, ...trick.map((p) => p.card)]);
  for (const past of view.playedTricks ?? []) for (const p of past.cards) seen.add(p.card);
  const unseen = DECK.filter((card) => !seen.has(card));
  if (trick.length !== 4 && unseen.some((c) => power(c) > power(winner.card))) return action;
  const ducks = view.choices.plays.filter((p) => p.card !== master && p.card !== "JK" && power(p.card) < power(winner.card));
  if (!ducks.length) return action;
  if (action.card !== master && action.card !== "JK" && pointsIn([action.card]) && power(action.card) < power(winner.card)) return action;
  const feed = ducks.filter(({ card }) => card[0] !== bid.suit && ["10", "J", "Q"].includes(card.slice(1)) && unseen.some((c) => rankAbove(c, card, master))).sort((a, b) => power(a.card) - power(b.card) || rank3(a.card) - rank3(b.card))[0];
  if (feed) return { type: "play", ...feed };
  if (action.card !== master && (action.card !== "JK" || view.trickNo >= 9 && !view.rules.allowLastJoker)) return action;
  const spare = ducks.filter((p) => !pointsIn([p.card])).sort((a, b) => Number(a.card[0] === bid.suit) - Number(b.card[0] === bid.suit) || rank3(a.card) - rank3(b.card))[0];
  return spare ? { type: "play", ...spare } : action;
}

// lab/table-strategy.js?v=1.1.20261129002331
function tableStrategyView({ scoringVersion, ...rules }, observations, situation) {
  return {
    ...observations,
    rules,
    scoringVersion,
    phase: situation,
    turn: observations.seat,
    selfRole: observations.declarer === observations.seat ? "declarer" : "unknown",
    call: null,
    friend: null,
    friendKnown: false,
    trick: [],
    trickNo: 1,
    lastTrick: null,
    playedTricks: [],
    jokerPlayed: false
  };
}
function visibleLastTrick(lastTrick, covered, trick) {
  if (!lastTrick || !covered(lastTrick.winner)) return lastTrick;
  const recent = { number: lastTrick.number, winner: lastTrick.winner, cards: [], points: null };
  if (!trick.length) recent.finalPlay = lastTrick.cards.at(-1);
  return recent;
}
function tablePlayView({ scoringVersion, ...rules }, observations) {
  const { seat, hand, contract, playedTricks: history, trick } = observations;
  const declarer = contract.seat;
  const friend = getPublicFriendSeat(observations);
  const covered = (player) => player === declarer || player === friend;
  const captured = Array.from({ length: 5 }, () => []);
  const playedTricks = history.map(({ winner, cards }, index) => {
    const scoringCards = cards.map((play) => play.card).filter(point2);
    if (!covered(winner)) captured[winner].push(...scoringCards);
    return { number: index + 1, winner, cards, points: scoringCards.length };
  });
  const counts = Array(5).fill(hand.length);
  for (const play of trick) counts[play.seat]--;
  return {
    ...observations,
    rules,
    scoringVersion,
    phase: "play",
    turn: seat,
    bid: contract,
    declarer,
    counts,
    friend,
    friendKnown: observations.friendReveal !== null,
    selfRole: getOwnRole(observations),
    captured,
    playedTricks,
    scores: captured.map((cards, player) => covered(player) ? null : cards.length),
    trickNo: 11 - hand.length,
    lastTrick: visibleLastTrick(playedTricks.at(-1) ?? null, covered, trick),
    jokerPlayed: jokerWasPlayed(observations)
  };
}
function modelOutput(action) {
  if (action.type === "bid" || action.type === "pass") return action;
  const { type, ...choice } = action;
  return choice;
}
function withTableStrategy(view, choose2) {
  const opening = conserveOpeningJoker(withJokerStatus(view));
  const table = protectCalledJoker(conserveMightyOnTrumpAce(opening));
  const decision = choose2(table);
  if (table.selfRole === "declarer") {
    decision.action = preferSideAcePlan(table, preferTrumpLead(table, decision.action));
  } else if (table.selfRole === "friend") {
    decision.action = coordinateFriendPlay(table, decision.action);
  }
  return decision;
}

// agent-kit/cooperative.js
function choose(observation) {
  return withTableStrategy(observation, (view) => ({ action: botDecision(protectPartner(view), policyPlay) })).action;
}
var cooperative_default = {
  id: "heuristic",
  label: "협력형",
  description: "팀원이 이길 때 점수를 보태고 위험한 점수 카드를 관리합니다.",
  selectContractAction(R, observations, situation) {
    return modelOutput(choose(tableStrategyView(R, observations, situation)));
  },
  pickCardToPlay(R, observations) {
    return modelOutput(choose(tablePlayView(R, observations)));
  }
};

// agent-kit/examples/cooperative-source.js
var cooperative_source_default = {
  ...cooperative_default,
  id: "cooperative_sample",
  label: "협력형 예제"
};
export {
  cooperative_source_default as default
};
