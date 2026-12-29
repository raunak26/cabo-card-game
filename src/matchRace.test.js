/** @jest-environment node */
const { applyMove, createGame, resolveMatch, view } = require('../server');

const cards = faces => faces.split(' ').map(face => ({ value: face.slice(0, -1), suit: face.slice(-1) }));
function table(hand = '7♠ A♥ 2♣ 3♦') {
  const game = createGame('ABC123', 'A', 'A');
  for (const id of ['B', 'C', 'D']) {
    applyMove(game, { type: 'JOIN_GAME', playerId: id, playerName: id });
  }
  game.state = 'playing';
  game.currentPlayerId = 'D';
  game.currentTurn = 3;
  game.matchId = 'opening';
  game.deck = cards('J♦ K♥ 6♦');
  game.discardPile = cards('7♦');
  game.players.forEach((p,i) => {
    p.cards = cards([hand, '7♥ 8♥', '7♣ 8♣', '9♠ 9♥'][i]);
  });
  return game;
}
function tap(game, playerId, at, targetPlayerId = playerId, targetCardIndex = 0, matchId = game.matchId) {
  return applyMove(game, {
    type: 'MATCH_DISCARD', playerId, targetPlayerId, targetCardIndex, matchId, receivedAt: 0
  }, undefined, at);
}
function give(game, recipientId, cardIndex = 0, playerId = 'A') {
  return applyMove(game, { type: 'GIVE_MATCH_CARD', playerId, recipientId, cardIndex, matchId: game.matchId });
}

test('arrival time decides a three-way race even when workers commit out of order', () => {
  const g = table();
  tap(g, 'B', 1070);
  tap(g, 'A', 1000);
  tap(g, 'C', 1499);
  expect(() => tap(g, 'D', 1500, 'A')).toThrow(/closed/);
  expect(resolveMatch(g, 1499)).toBeNull();
  expect(g.players.map(p => p.cards.length)).toEqual([4, 2, 2, 2]);
  const result = resolveMatch(g, 1500);
  expect(result.playerId).toBe('A');
  expect(resolveMatch(g, 1501)).toBeNull();
  expect(g.discardPile).toEqual(cards('7♦ 7♠'));
  expect(g.handoff).toEqual({ winnerId: 'A', recipients: ['B', 'C'] });
  expect(() => give(g, 'C')).toThrow(/pending/);
  expect(() => give(g, 'B', 0, 'D')).toThrow(/pending/);
  expect(() => give(g, 'B', 3)).toThrow(/Choose/);
  expect(() => tap(g, 'C', 1502)).toThrow(/give out/);
  give(g, 'B', 2);
  expect(() => give(g, 'B')).toThrow(/pending/);
  give(g, 'C', 1);
  expect(g.handoff).toBeNull();
  expect(g.players.map(p => p.cards)).toEqual([cards('A♥'), cards('7♥ 8♥ 3♦'), cards('7♣ 8♣ 2♣'), cards('9♠ 9♥')]);
  expect(() => tap(g, 'B', 1700, 'B', 0, 'opening')).toThrow(/pile changed/);
  tap(g, 'C', 1701);
  resolveMatch(g, 2201);
  expect(g.discardPile).toEqual(cards('7♦ 7♠ 7♣'));
  expect(g.currentPlayerId).toBe('D');
});

test('wrong guesses add one private penalty, never a gift or an extra entry', () => {
  const g = table();
  expect(tap(g, 'D', 0, 'A', 1).success).toBe(false);
  expect(g.matchRace).toBeNull();
  tap(g, 'A', 1000);
  expect(tap(g, 'B', 1100, 'C', 1).success).toBe(false);
  expect(() => tap(g, 'B', 1200)).toThrow(/already/);
  expect(() => tap(g, 'A', 1200)).toThrow(/already/);
  expect(() => applyMove(g, { type: 'DRAW_CARD', playerId: 'D' })).toThrow(/race/);
  const visible = view(g, 'D', { type: 'MATCH_PENDING' }).game;
  expect(visible.matchRace).toEqual({ entered: false, remainingMs: 0 });
  expect(visible.players.flatMap(p => p.cards).every(c => c === null)).toBe(true);
  resolveMatch(g, 1500);
  expect(g.handoff).toBeNull();
  expect(g.players[1].cards).toEqual(cards('7♥ 8♥ K♥'));
  expect(g.players[2].cards).toEqual(cards('7♣ 8♣'));
  expect(g.players[3].cards).toEqual(cards('9♠ 9♥ 6♦'));
});

test.each(['7♠', '7♠ A♥'])('the winner stops giving when out of cards: %s', hand => {
  const g = table(hand);
  tap(g, 'A', 1000);
  tap(g, 'B', 1001);
  tap(g, 'C', 1002);
  resolveMatch(g, 1500);
  if (hand.length > 2) give(g, 'B');
  expect(g.players[0].cards).toEqual([]);
  expect(g.players[1].cards).toEqual(cards(hand.length > 2 ? '7♥ 8♥ A♥' : '7♥ 8♥'));
  expect(g.players[2].cards).toEqual(cards('7♣ 8♣'));
  expect(g.handoff).toBeNull();
  expect(g.matchRace).toBeNull();
  expect(() => tap(g, 'A', 1600, 'B')).toThrow(/Cannot match/);
  expect(applyMove(g, { type: 'DRAW_CARD', playerId: 'D' }).type).toBe('CARD_DRAWN');
});

test('if two players pick the same slot, discard once and replace it only once', () => {
  const g = table();
  tap(g, 'A', 1000, 'B');
  tap(g, 'C', 1010);
  tap(g, 'B', 1020);
  resolveMatch(g, 1500);
  expect(g.handoff.recipients).toEqual(['B', 'C']);
  expect(g.discardPile).toEqual(cards('7♦ 7♥'));
  give(g, 'B', 1);
  give(g, 'C', 1);
  expect(g.players[1].cards).toEqual(cards('8♥ A♥'));
  expect(g.players[2].cards).toEqual(cards('7♣ 8♣ 2♣'));
  expect(g.handoff).toBeNull();
});

test('leaving cannot strand a race or handoff', () => {
  const g = table();
  tap(g, 'B', 1000);
  applyMove(g, { type: 'LEAVE_GAME', playerId: 'B' });
  expect(g.matchRace).toBeNull();
  tap(g, 'A', 1100);
  tap(g, 'C', 1150);
  resolveMatch(g, 1600);
  applyMove(g, { type: 'LEAVE_GAME', playerId: 'A' });
  expect(g.handoff).toBeNull();
  expect(g.currentPlayerId).toBe('D');
});

test.each(['race', 'handoff'])('last turn departure during a %s waits for gifts before scoring', stage => {
  const g = table();
  g.caboCallerId = 'C';
  g.finalTurns = ['D'];
  tap(g, 'A', 0);
  tap(g, 'B', 20);
  if (stage === 'handoff') resolveMatch(g, 500);
  applyMove(g, { type: 'LEAVE_GAME', playerId: 'D' });
  expect(g.state).toBe('playing');
  if (stage === 'race') resolveMatch(g, 500);
  expect(g.results).toEqual([]);
  give(g, 'B', 2);
  expect(g.state).toBe('finished');
  expect(g.players.map(p => p.score)).toEqual([3,18,15]);
});
