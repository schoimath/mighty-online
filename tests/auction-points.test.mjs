import assert from 'node:assert/strict';
import test from 'node:test';
import {createGame, applyAction, getView} from '../table-deal.js';

// The shared board module also initializes the sound and screen-size listeners.
globalThis.window = {matchMedia:() => ({matches:false})};
globalThis.document = {addEventListener() {}};
const {auctionPointsForSuit} = await import('../game-ui.js');

function auction(minBid, opening) {
  const game = createGame({rules:{minBid}, random:() => 0});
  if (opening) applyAction(game, game.turn, {type:'bid', ...opening});
  return {game, bids:getView(game,game.turn).choices.bids};
}

test('switching to NT defaults to the matching suited bid even when a higher number was selected', () => {
  for (const suit of ['S','H','D','C']) {
    const {bids} = auction(14,{suit,points:14});
    assert.equal(auctionPointsForSuit(bids,'N',15),14);
    assert.equal(auctionPointsForSuit(bids,'N',19),14);
    assert.equal(auctionPointsForSuit(bids,'H',14),15);
    assert.equal(auctionPointsForSuit(bids,'H',19),19);
  }
});

test('opening rules, previous NT and suited twenty all use their own lowest legal NT', () => {
  for (let minBid=13; minBid<=20; minBid++) {
    assert.equal(auctionPointsForSuit(auction(minBid).bids,'N',20),minBid);
  }
  const afterNT = auction(14,{suit:'N',points:14});
  assert.equal(auctionPointsForSuit(afterNT.bids,'N',19),15);
  const last = auction(14,{suit:'D',points:20});
  assert.equal(auctionPointsForSuit(last.bids,'N'),20);
  assert.equal(auctionPointsForSuit(last.bids,'D'),undefined);
});

test('a player may still select and submit a higher NT after choosing that suit', () => {
  const {game, bids} = auction(14,{suit:'H',points:14});
  const defaultPoints = auctionPointsForSuit(bids,'N',15);
  const deliberate = bids.find(bid => bid.suit === 'N' && bid.points === defaultPoints+3);
  applyAction(game,game.turn,{type:'bid',...deliberate});
  assert.equal(game.bid.suit,'N');
  assert.equal(game.bid.points,17);
});
