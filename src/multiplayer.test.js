/** @jest-environment node */
const { once } = require('events');
const WebSocket = require('ws');
const { createServer } = require('../server');

// Deal in reading order: player hands, initial discard, then the draws.
const deal = (order) => order.split(' ').reverse().map((face) => ({
  value: face.slice(0, -1), suit: face.slice(-1)
}));
const faces = (game, index) => game.players[index].cards.map((card) =>
  card && card.value + card.suit
);
const hidden = [null, null, null, null];
const ids = ['Mira', 'Leo', 'Asha', 'Sam'];
let server;
let clients;
let gameCode;
let seats;

async function send(index, type, data = {}, recipients = seats) {
  const messages = recipients.map((i) => once(clients[i], 'message').then(([raw]) => JSON.parse(raw)));
  clients[index].send(JSON.stringify({ type, gameCode, playerId: ids[index], ...data }));
  return Promise.all(messages);
}

async function move(index, type, data, recipients) {
  const messages = await send(index, type, data, recipients);
  return messages.map((message) => {
    expect(message.type).not.toBe('ERROR');
    return message.game;
  });
}

async function rejected(index, type, data, reason) {
  const [message] = await send(index, type, data, [index]);
  expect(message).toMatchObject({ type: 'ERROR', message: expect.stringMatching(reason) });
}

async function openRound(order, playerCount = 2, timeoutMs = 20) {
  seats = Array.from({ length: playerCount }, (_, index) => index);
  clients = [];
  server = createServer({ port: 0, newDeck: () => deal(order), timeoutMs });
  await once(server, 'listening');
  clients = seats.map(() => new WebSocket(`ws://127.0.0.1:${server.address().port}`));
  await Promise.all(clients.map((client) => once(client, 'open')));
  const [room] = await move(0, 'CREATE_GAME', { playerName: ids[0] }, [0]);
  gameCode = room.code;
  for (const i of seats.slice(1)) {
    await move(i, 'JOIN_GAME', { playerName: ids[i] }, seats.slice(0, i + 1));
  }
  return move(0, 'START_GAME');
}

async function hideAll(round = 1) {
  let views;
  for (const i of seats) views = await move(i, 'HIDE_CARDS', { round });
  for (const view of views) {
    expect(view.state).toBe('playing');
    expect(view.players.every(p => p.cards.every(card => card === null))).toBe(true);
  }
  return views;
}

async function start(order, playerCount) {
  await openRound(order, playerCount);
  return hideAll();
}

afterEach(async () => {
  clients.forEach((client) => client.terminate());
  await new Promise((resolve) => server.close(resolve));
});

async function discard(index) {
  await move(index, 'DRAW_CARD');
  return move(index, 'DISCARD_DRAWN');
}

const match = (target, targetCardIndex, matchId) => ({
  targetPlayerId: ids[target], targetCardIndex, matchId
});
async function settled() {
  return Promise.all(seats.map(async i => {
    const [raw] = await once(clients[i], 'message');
    const result = JSON.parse(raw);
    expect(result.type).toBe('MATCH_DISCARD_RESULT');
    expect(result.success).toBe(true);
    return result.game;
  }));
}
const pair = { playerCardIndex: 2, opponentId: ids[1], opponentCardIndex: 2 };

test('each player sees the top two once; nobody can play until all hands are hidden', async () => {
  const [a, b] = await openRound('2♠ K♦ 5♦ 4♣ K♥ A♦ 5♠ 6♣ K♠ 3♦ 8♥');
  expect(a).toMatchObject({ state: 'memorizing', currentPlayerId: null, discardPile: [] });
  expect(faces(a, 0)).toEqual(['2♠', 'K♦', null, null]);
  expect(faces(a, 1)).toEqual(hidden);
  expect(faces(b, 0)).toEqual(hidden);
  expect(faces(b, 1)).toEqual(['K♥', 'A♦', null, null]);
  const [ready, waiting] = await move(0, 'HIDE_CARDS', { round: 1 });
  expect(ready.state).toBe('memorizing');
  expect(faces(ready, 0)).toEqual(hidden);
  expect(faces(waiting, 1)).toEqual(faces(b, 1));
  await rejected(0, 'DRAW_CARD', {}, /not currently playing/);
  await rejected(0, 'CALL_CABO', {}, /not currently playing/);
  await rejected(1, 'MATCH_DISCARD', match(1, 0), /not currently playing/);
  const [duplicate] = await move(0, 'HIDE_CARDS', { round: 1 });
  expect(duplicate).toEqual(ready);
  const [first, second] = await move(1, 'HIDE_CARDS', { round: 1 });
  expect(first).toMatchObject({ state: 'playing', currentPlayerId: ids[0] });
  expect(first).toEqual(second);
  expect(faces(first, 0)).toEqual(hidden);
  expect(faces(second, 1)).toEqual(hidden);
  await rejected(0, 'HIDE_CARDS', { round: 1 }, /over/);
});

test('matches, penalties and replacements never reveal hand cards', async () => {
  await start('2♠ K♦ 5♦ 4♣ K♥ A♦ 5♠ 6♣ K♠ 3♦ 8♥');
  await rejected(1, 'DRAW_CARD', {}, /Not your turn/);
  const [drawn, observer] = await move(0, 'DRAW_CARD');
  expect(drawn.drawnCard.value).toBe('3');
  expect(observer.drawnCard).toBeNull();
  await move(1, 'MATCH_DISCARD', match(0, 1, drawn.matchId));
  const [pending] = await settled();
  expect(pending.handoff).toEqual({ winnerId: ids[1], recipients: [ids[0]] });
  const [first, second] = await move(1, 'GIVE_MATCH_CARD', {
    matchId: pending.matchId, recipientId: ids[0], cardIndex: 1
  });
  expect(first.currentPlayerId).toBe(ids[0]);
  expect(first.drawnCard).toEqual(drawn.drawnCard);
  expect(first.discardPile.at(-1)).toEqual({ value: 'K', suit: '♦' });
  expect(faces(first, 0)).toEqual(hidden);
  expect(faces(second, 1)).toEqual([null, null, null]);
  await move(1, 'MATCH_DISCARD', match(1, 0, first.matchId));
  const [, own] = await settled();
  expect(faces(own, 1)).toEqual([null, null]);
  const [wrong, other] = await move(1, 'MATCH_DISCARD', match(0, 0, own.matchId));
  expect(faces(wrong, 0)).toEqual(faces(first, 0));
  expect(faces(other, 1)).toEqual([null, null, null]);
  expect(wrong.currentPlayerId).toBe(ids[0]);
  const [after] = await move(0, 'REPLACE_CARD', { cardIndex: 3 });
  expect(after.discardPile.at(-1).value).toBe('A');
  expect(faces(after, 0)).toEqual(hidden);
});

test('opponent peek is a private event, not persistent visibility', async () => {
  await start('2♠ 3♦ 4♦ 6♣ 9♥ 5♦ 6♠ A♦ K♦ 9♠ 10♣');
  await discard(0);
  const [a, b] = await send(0, 'PEEK_OPPONENT_CARD', { opponentId: ids[1], cardIndex: 3 });
  expect(a).toMatchObject({ type: 'OPPONENT_CARD_PEEKED', card: { value: 'A', suit: '♦' } });
  expect(b.card).toBeUndefined();
  expect(faces(a.game, 1)).toEqual(hidden);
  expect(faces(b.game, 1)).toEqual(hidden);
  await move(1, 'MATCH_DISCARD', match(1, 0, a.game.matchId));
  const [shifted] = await settled();
  expect(faces(shifted, 1)).toEqual([null, null, null]);
  await move(1, 'DRAW_CARD');
  const [observer, owner] = await move(1, 'REPLACE_CARD', { cardIndex: 2 });
  expect(faces(observer, 1)).toEqual([null, null, null]);
  expect(faces(owner, 1)).toEqual([null, null, null]);
  expect(observer.discardPile.at(-1).value).toBe('A');
  expect(observer.pendingAction).toBeNull();
});

test('blind swap hides both new cards, and a subsequent own peek only reveals its target', async () => {
  await start('2♣ 3♦ Q♥ 4♣ 6♠ A♦ 5♠ 6♣ K♦ J♠ 8♠');
  await discard(0);
  await rejected(0, 'REPLACE_CARD', { cardIndex: 0 }, /Draw a card/);
  const [a, b] = await move(0, 'SWITCH_CARDS', { ...pair, opponentCardIndex: 0 });
  expect(faces(a, 0)).toEqual(hidden);
  expect(faces(b, 1)).toEqual(hidden);
  await discard(1);
  const [observer, owner] = await send(1, 'PEEK_OWN_CARD', { cardIndex: 0 });
  expect(owner).toMatchObject({ type: 'CARD_PEEKED', card: { value: 'Q', suit: '♥' } });
  expect(observer.card).toBeUndefined();
  expect(faces(owner.game, 1)).toEqual(hidden);
  expect(faces(observer.game, 1)).toEqual(hidden);
});

test.each([true, false])('guided preview stays private across a match, switch=%s', async (shouldSwitch) => {
  await start('2♣ 3♦ Q♥ 4♣ K♥ A♦ 5♠ 6♣ 7♠ K♠ 2♠ 3♠');
  await discard(0);
  const [peek] = await move(0, 'GUIDED_PEEK', pair, [0]);
  expect(peek.pendingAction.selection).toMatchObject({
    playerCard: { value: 'Q', suit: '♥' }, opponentCard: { value: '5', suit: '♠' }
  });
  expect(faces(peek, 0)).toEqual(hidden);
  expect(faces(peek, 1)).toEqual(hidden);
  await rejected(0, 'GUIDED_PEEK', { ...pair, playerCardIndex: 3 }, /inspected/);
  await move(1, 'MATCH_DISCARD', match(1, 0, peek.matchId));
  const [actor, opponent] = await settled();
  expect(actor.pendingAction.selection.opponentCardIndex).toBe(1);
  expect(opponent.pendingAction.selection).toBeNull();
  expect(faces(opponent, 1)).toEqual([null, null, null]);
  const [a, b] = await move(0, 'COMPLETE_GUIDED_SWITCH', { shouldSwitch });
  expect(a.pendingAction).toBeNull();
  expect(faces(a, 0)).toEqual(hidden);
  expect(faces(a, 1)).toEqual([null, null, null]);
  expect(faces(b, 1)[1]).toBeNull();
  expect(b.currentPlayerId).toBe(ids[1]);
  await move(1, 'CALL_CABO');
  await discard(1);
  const [final] = await discard(0);
  expect(faces(final, 0)[2]).toBe(shouldSwitch ? '5♠' : 'Q♥');
  expect(faces(final, 1)[1]).toBe(shouldSwitch ? 'Q♥' : '5♠');
});

test('matching away an inspected card cancels the swap rather than switching its replacement', async () => {
  await start('2♣ 3♦ Q♥ 4♣ 5♠ A♦ K♥ 6♣ 7♠ K♠');
  await discard(0);
  const [peek] = await move(0, 'GUIDED_PEEK', pair, [0]);
  await move(1, 'MATCH_DISCARD', match(1, 2, peek.matchId));
  const [a] = await settled();
  expect(a.pendingAction).toBeNull();
  expect(a.currentPlayerId).toBe(ids[1]);
  expect(faces(a, 1)).toEqual([null, null, null]);
  await rejected(0, 'COMPLETE_GUIDED_SWITCH', { shouldSwitch: true }, /No action/);
});

const tiedDeal = 'A♥ 2♠ 3♦ Q♠ K♦ 2♥ 4♥ K♣ 5♠ 6♠ 4♠';

test('a delayed draw does not take another card, including on the next lap', async () => {
  const [initial] = await start(tiedDeal);
  const request = { turnId: initial.turnId };
  expect(request.turnId).toBeTruthy();
  const [draw, observer] = await move(0, 'DRAW_CARD', request);
  expect(draw.deck).toHaveLength(initial.deck.length - 1);
  expect(observer.drawnCard).toBeNull();
  expect(await move(0, 'DRAW_CARD', request, [0])).toEqual([draw]);
  await move(0, 'DISCARD_DRAWN');
  const [next] = await discard(1);
  expect(next.currentPlayerId).toBe(initial.currentPlayerId);
  expect(next.turnId).not.toBe(initial.turnId);
  expect(await move(0, 'DRAW_CARD', request, [0])).toEqual([next]);
  expect(next.drawnCard).toBeNull();
});

test('local server restores a private draw and revokes the token on explicit leave', async () => {
  await openRound(tiedDeal, 2, 2000);
  await move(1, 'LEAVE_GAME');
  const [host, guest] = await send(1, 'JOIN_GAME', { playerName: ids[1] });
  expect(guest.token).toBeTruthy();
  expect(host.token).toBeUndefined();
  await move(0, 'START_GAME');
  await hideAll(2);
  await discard(0);
  const [, draw] = await move(1, 'DRAW_CARD');
  expect(draw.drawnCard).toBeTruthy();
  clients[1].terminate();
  clients[1] = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  await once(clients[1], 'open');
  const [restored] = await send(1, 'RESUME', { token: guest.token }, [1]);
  expect(restored.game).toEqual(draw);
  await move(1, 'LEAVE_GAME');
  const [revoked] = await send(1, 'RESUME', { token: guest.token }, [1]);
  expect(revoked.type).toBe('GAME_LEFT');
});

async function finish() {
  await move(0, 'CALL_CABO');
  await discard(0);
  return discard(1);
}

test('tied 18-point hands share first place, and both must ready up for a clean rematch', async () => {
  await start(tiedDeal);
  await rejected(0, 'PLAY_AGAIN', {}, /Finish/);
  await rejected(0, 'START_GAME', {}, /lobby/);
  const [a, b] = await finish();
  expect(a).toEqual(b);
  expect(a.state).toBe('finished');
  expect(a.results.map(({ rank, score }) => [rank, score])).toEqual([[1, 18], [1, 18]]);
  expect(faces(a, 1)).toEqual(['K♦', '2♥', '4♥', 'K♣']);
  const [waiting] = await move(1, 'PLAY_AGAIN');
  expect(waiting.state).toBe('finished');
  expect(waiting.players.map((p) => p.readyForRematch)).toEqual([false, true]);
  const [first, second] = await move(0, 'PLAY_AGAIN');
  expect(first).toMatchObject({
    code: a.code, state: 'memorizing', round: 2, results: [], currentPlayerId: null,
    drawnCard: null, pendingAction: null, caboCallerId: null, caboTurnsRemaining: 0
  });
  expect(first.players.every((p) => !p.readyForRematch && !p.score)).toBe(true);
  expect(faces(first, 0)).toEqual(['A♥', '2♠', null, null]);
  expect(faces(second, 0)).toEqual(hidden);
  expect(faces(second, 1)).toEqual(['K♦', '2♥', null, null]);
  await rejected(0, 'HIDE_CARDS', { round: 1 }, /over/);
  await hideAll(2);
  const [again] = await finish();
  expect(again.state).toBe('finished');
});

test('replaying a rematch vote cannot deal twice, reopen a peek or vote in the next round', async () => {
  await start(tiedDeal);
  await finish();
  const vote = { round: 1 };
  const [waiting] = await move(1, 'PLAY_AGAIN', vote);
  expect(await move(1, 'PLAY_AGAIN', vote, [1])).toEqual([waiting]);
  const [dealt] = await move(0, 'PLAY_AGAIN', vote);
  expect(dealt.round).toBe(2);
  expect(await move(0, 'PLAY_AGAIN', vote, [0])).toEqual([dealt]);
  const [hiddenHand] = await move(0, 'HIDE_CARDS', { round: 2 });
  expect(await move(0, 'PLAY_AGAIN', vote, [0])).toEqual([hiddenHand]);
  await move(1, 'HIDE_CARDS', { round: 2 });
  const [finished] = await finish();
  expect(await move(0, 'PLAY_AGAIN', vote, [0])).toEqual([finished]);
  const [next] = await move(1, 'PLAY_AGAIN', { round: 2 });
  expect(next.state).toBe('finished');
  expect(next.players.map(p => p.readyForRematch)).toEqual([false, true]);
});

test.each([['9♠', 'PEEK_OPPONENT_CARD'], ['J♣', 'SWITCH_CARDS'], ['K♣', 'GUIDED_PEEK']])(
  'Cabo blocks %s and matches, then exactly one opponent turn finishes the game',
  async (lastCard, action) => {
    await start(`A♥ 2♠ 3♦ Q♠ K♦ 2♥ 4♥ 3♣ 5♠ 6♠ ${lastCard}`);
    const [called] = await move(0, 'CALL_CABO');
    await rejected(1, 'MATCH_DISCARD', match(0, 0, called.matchId), /protected/);
    const [turn] = await discard(0);
    expect(turn).toMatchObject({ currentPlayerId: ids[1], caboTurnsRemaining: 1 });
    await discard(1);
    await rejected(1, action, { ...pair, opponentId: ids[0], cardIndex: 0 }, /protected/);
    const [a, b] = await move(1, 'SKIP_ACTION');
    expect(a).toEqual(b);
    expect(a.state).toBe('finished');
    expect(a.results.map((p) => [p.name, p.rank, p.score])).toEqual([['Leo', 1, 8], ['Mira', 2, 18]]);
    await rejected(0, 'DRAW_CARD', {}, /not currently playing/);
  }
);

test('leaving keeps both final scores, then the remaining player can host again', async () => {
  await start(tiedDeal);
  const [, final] = await finish();
  const [left, remaining] = await send(0, 'LEAVE_GAME');
  expect(left.type).toBe('GAME_LEFT');
  expect(remaining.game.results).toEqual(final.results);
  const [lobby] = await move(1, 'PLAY_AGAIN', {}, [1]);
  expect(lobby).toMatchObject({ state: 'lobby', host: ids[1], results: [] });
  expect(lobby.players).toHaveLength(1);
  await move(0, 'JOIN_GAME', { playerName: ids[0] });
  await move(1, 'START_GAME');
  const [, started] = await hideAll(2);
  expect(started.currentPlayerId).toBe(ids[1]);
});

const fourDeal = 'A♥ 2♠ 3♦ Q♠ K♦ 2♥ 4♥ K♣ 10♠ 8♦ Q♣ 3♠ A♠ 6♠ 7♥ 5♥ ' +
  '5♠ 6♥ 4♠ 3♣ 5♣ 2♦ A♦ 4♣ 6♦';

async function leave(index, disconnect = false) {
  seats = seats.filter((i) => i !== index);
  if (!disconnect) return move(index, 'LEAVE_GAME', {}, seats);
  const updates = seats.map((i) => once(clients[i], 'message').then(([raw]) => JSON.parse(raw).game));
  clients[index].close();
  return Promise.all(updates);
}

test('a departing last unready player does not block the start', async () => {
  await openRound(fourDeal, 4);
  for (const i of [1, 2, 3]) await move(i, 'HIDE_CARDS', { round: 1 });
  const remaining = await leave(0, true);
  for (const game of remaining) {
    expect(game).toMatchObject({ state: 'playing', currentPlayerId: ids[1], host: ids[1] });
    game.players.forEach(p => expect(p.cards).toEqual(hidden));
  }
});

test('leaving one player at the opening peek returns them to the lobby', async () => {
  await openRound(tiedDeal);
  const [lobby] = await leave(1);
  expect(lobby.state).toBe('lobby');
  expect(lobby.players[0].cards).toEqual([]);
});

test('four seats: final turns wrap past the host once and a rematch requires all four votes', async () => {
  const views = await openRound(fourDeal, 4);
  views.forEach((game, i) => {
    game.players.forEach((player, j) => {
      expect(player.cards.map(Boolean)).toEqual([i === j, i === j, false, false]);
    });
  });
  await hideAll();
  await discard(0);
  await discard(1);
  await move(2, 'CALL_CABO');
  for (const [i, next, count] of [[2, 3, 3], [3, 0, 2], [0, 1, 1]]) {
    for (const game of await discard(i)) {
      expect(game).toMatchObject({ currentPlayerId: ids[next], caboTurnsRemaining: count });
    }
  }
  const final = await discard(1);
  final.forEach((game) => expect(game).toEqual(final[0]));
  expect(final[0].state).toBe('finished');
  expect(final[0].results.map((p) => [p.name, p.rank, p.score])).toEqual([
    ['Mira', 1, 18], ['Leo', 1, 18], ['Sam', 3, 19], ['Asha', 4, 33]
  ]);
  for (const i of [2, 1, 0]) {
    const [waiting] = await move(i, 'PLAY_AGAIN');
    expect(waiting.state).toBe('finished');
  }
  const rematch = await move(3, 'PLAY_AGAIN');
  rematch.forEach((game) => expect(game).toMatchObject({
    state: 'memorizing', round: 2, results: [], caboTurnsRemaining: 0, caboCallerId: null
  }));
});

test('a pending player leaving after Cabo removes only their turn; ready survivors can rematch', async () => {
  await start(fourDeal, 4);
  await move(0, 'CALL_CABO');
  await discard(0);
  const [after] = await leave(2);
  expect(after).toMatchObject({ currentPlayerId: ids[1], caboTurnsRemaining: 2 });
  const [last] = await discard(1);
  expect(last).toMatchObject({ currentPlayerId: ids[3], caboTurnsRemaining: 1 });
  const [final] = await discard(3);
  expect(final.state).toBe('finished');
  expect(final.results).toHaveLength(3);
  await move(1, 'PLAY_AGAIN');
  await move(3, 'PLAY_AGAIN');
  const rematch = await leave(0, true);
  rematch.forEach((game) => expect(game).toMatchObject({
    state: 'memorizing', round: 2, host: ids[1], currentPlayerId: null
  }));
});

test('a player who finished their turn can disconnect without taking another turn away', async () => {
  await start(fourDeal, 4);
  await move(0, 'CALL_CABO');
  await discard(0);
  await discard(1);
  const [after] = await leave(1, true);
  expect(after).toMatchObject({ currentPlayerId: ids[2], currentTurn: 1, caboTurnsRemaining: 2 });
  const [last] = await discard(2);
  expect(last).toMatchObject({ currentPlayerId: ids[3], caboTurnsRemaining: 1 });
  const [final] = await leave(3);
  expect(final.state).toBe('finished');
});

test('caller disconnecting during their draw leaves exactly one turn for each opponent', async () => {
  await start(fourDeal, 4);
  await discard(0);
  await move(1, 'CALL_CABO');
  await move(1, 'DRAW_CARD');
  const [after] = await leave(1, true);
  expect(after).toMatchObject({ currentPlayerId: ids[2], caboTurnsRemaining: 3, drawnCard: null });
  await discard(2);
  await discard(3);
  const [final] = await discard(0);
  expect(final.state).toBe('finished');
});

test('turn order survives a player leaving before the active seat and the last seat leaving on turn', async () => {
  await start(fourDeal, 4);
  await discard(0);
  const [after] = await leave(0);
  expect(after).toMatchObject({ currentPlayerId: ids[1], currentTurn: 0, host: ids[1] });
  const [next] = await discard(1);
  expect(next.currentPlayerId).toBe(ids[2]);
  await discard(2);
  const [wrapped] = await leave(3, true);
  expect(wrapped).toMatchObject({ currentPlayerId: ids[1], currentTurn: 0 });
});
