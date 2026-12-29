/** @jest-environment node */
const { once } = require('events');
const http = require('http');
const WebSocket = require('ws');
const { attachRooms } = require('../rooms');

// Simulate independent worker cursors and async deduplication at delivery time.
function testQueue() {
  const events = new Map();
  const cursors = new Map();
  return {
    async send(topic, value, { idempotencyKey }) {
      if (!events.has(idempotencyKey)) {
        events.set(idempotencyKey, { topic, json: JSON.stringify(value) });
      }
    },
    async receive(topic, group, handler, { limit }) {
      const log = [...events.values()].filter(item => item.topic === topic);
      const pos = cursors.get(group) || 0;
      const batch = log.slice(pos, pos + limit);
      for (const event of batch) handler(JSON.parse(event.json));
      cursors.set(group, pos + batch.length);
      return { ok: !!batch.length };
    }
  };
}

const newDeck = () => (
  '7♠ A♠ 2♠ 3♠ 7♥ A♥ 2♥ 3♥ 7♣ A♣ 2♣ 3♣ 4♠ 5♠ 6♠ 8♠ ' +
  '4♥ 5♥ 6♥ 8♥ 4♣ 5♣ 6♣ 8♣ 4♦ 5♦ 6♦ 8♦ 9♠ 9♥ 9♦ 9♣ K♦ 7♦'
).split(' ').reverse().map(face => ({ value: face.slice(0, -1), suit: face.slice(-1) }));

let servers, sockets, gameCode, queue;
beforeEach(async () => {
  queue = testQueue();
  sockets = [];
  servers = [http.createServer(), http.createServer()];
  for (const server of servers) {
    attachRooms(server, queue, { pollMs: 10, newDeck });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
});
afterEach(async () => {
  sockets.forEach(socket => socket.terminate());
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
});

async function connect(index, playerId) {
  const ws = new WebSocket(`ws://127.0.0.1:${servers[index].address().port}/api/ws`);
  sockets.push(ws);
  await once(ws, 'open');
  const inbox = [];
  ws.on('message', data => inbox.push(JSON.parse(data)));
  async function read(type) {
    const end = Date.now() + 2000;
    while (Date.now() < end) {
      const event = inbox.shift();
      if (event?.type === type) return event;
      if (event?.type === 'ERROR') throw new Error(event.message);
      if (!event) await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`Missing ${type} for ${playerId}`);
  }
  return {
    read, ws,
    send(type, extra = {}) {
      ws.send(JSON.stringify({ type, playerId, gameCode, playerName: playerId, ...extra }));
    }
  };
}

test('two workers: concurrent moves, private seat recovery and end-of-round reveal', async () => {
  const a = await connect(0, 'Amy');
  const b = await connect(1, 'Ben');
  a.send('CREATE_GAME');
  const room = await a.read('GAME_CREATED');
  gameCode = room.gameCode;
  b.send('JOIN_GAME');
  const joined = await b.read('GAME_JOINED');
  expect(JSON.stringify(joined)).not.toContain(room.token);
  expect((await a.read('GAME_JOINED')).game.players).toHaveLength(2);
  a.send('START_GAME');
  for (const client of [a, b]) {
    const { game } = await client.read('GAME_STARTED');
    expect(game.players.flatMap(p => p.cards).filter(Boolean)).toHaveLength(2);
  }
  a.send('HIDE_CARDS', { round: 1 });
  b.send('HIDE_CARDS', { round: 1 });
  for (const client of [a, b]) {
    let { game } = await client.read('GAME_UPDATED');
    if (game.state === 'memorizing') game = (await client.read('GAME_UPDATED')).game;
    expect(game.state).toBe('playing');
    expect(game.players.flatMap(p => p.cards).filter(Boolean)).toHaveLength(0);
  }
  a.send('CALL_CABO');
  const { game: called } = await a.read('CABO_CALLED');
  const request = { turnId: called.turnId };
  a.send('DRAW_CARD', request);
  a.send('DRAW_CARD', request);
  const draw = await a.read('CARD_DRAWN');
  expect(draw.game.drawnCard).toBeTruthy();
  expect(draw.game.deck).toHaveLength(called.deck.length - 1);
  expect((await b.read('CARD_DRAWN')).game.drawnCard).toBeNull();
  a.send('DRAW_CARD', request);
  expect((await a.read('GAME_UPDATED')).game).toEqual(draw.game);
  a.ws.terminate();
  const resumed = await connect(1, 'Amy');
  resumed.send('RESUME', { token: joined.token });
  expect((await resumed.read('GAME_LEFT')).game).toBeUndefined();
  resumed.send('RESUME', { token: room.token });
  expect((await resumed.read('GAME_UPDATED')).game).toEqual(draw.game);
  resumed.send('REPLACE_CARD', { cardIndex: 0 });
  expect((await resumed.read('CARD_REPLACED')).game.currentPlayerId).toBe('Ben');
  expect((await b.read('CARD_REPLACED')).game.currentPlayerId).toBe('Ben');
  b.send('DRAW_CARD');
  await b.read('CARD_DRAWN');
  b.send('REPLACE_CARD', { cardIndex: 0 });
  const result = await resumed.read('CARD_REPLACED');
  expect(result.game.state).toBe('finished');
  expect(result.game.results).toEqual((await b.read('CARD_REPLACED')).game.results);
  b.send('PLAY_AGAIN', { round: 1 });
  const waiting = await b.read('GAME_UPDATED');
  expect((await resumed.read('GAME_UPDATED')).game).toEqual(waiting.game);
  b.send('PLAY_AGAIN', { round: 1 });
  expect((await b.read('GAME_UPDATED')).game).toEqual(waiting.game);
  resumed.send('PLAY_AGAIN', { round: 1 });
  const next = await resumed.read('GAME_STARTED');
  expect(next.game.round).toBe(2);
  expect((await b.read('GAME_STARTED')).game.round).toBe(2);
  resumed.send('PLAY_AGAIN', { round: 1 });
  expect((await resumed.read('GAME_UPDATED')).game).toEqual(next.game);
  resumed.send('LEAVE_GAME');
  await resumed.read('GAME_LEFT');
  expect((await b.read('PLAYER_LEFT')).game.players).toHaveLength(1);
});

test('a slow duplicate draw cannot block using the card the player has already seen', async () => {
  const a = await connect(0, 'Amy');
  const b = await connect(1, 'Ben');
  a.send('CREATE_GAME');
  gameCode = (await a.read('GAME_CREATED')).gameCode;
  b.send('JOIN_GAME');
  await a.read('GAME_JOINED');
  a.send('START_GAME');
  await a.read('GAME_STARTED');
  a.send('HIDE_CARDS', { round: 1 });
  await a.read('GAME_UPDATED');
  b.send('HIDE_CARDS', { round: 1 });
  const { game } = await a.read('GAME_UPDATED');
  a.send('DRAW_CARD', { turnId: game.turnId });
  const draw = await a.read('CARD_DRAWN');
  expect(draw.game.drawnCard.value).toBe('A');

  const receive = queue.receive;
  queue.receive = async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 25));
    return receive(...args);
  };
  a.send('DRAW_CARD', { turnId: game.turnId });
  a.send('DISCARD_DRAWN');
  const played = await a.read('CARD_DISCARDED');
  expect(played.game.discardPile.at(-1)).toEqual(draw.game.drawnCard);
  expect(played.game.deck).toEqual(draw.game.deck);
  expect(played.game.currentPlayerId).toBe('Ben');
});

test('concurrent joins across workers retain both seats', async () => {
  const a = await connect(0, 'Amy');
  const b = await connect(1, 'Ben');
  const c = await connect(0, 'Cleo');
  a.send('CREATE_GAME');
  gameCode = (await a.read('GAME_CREATED')).gameCode;
  b.send('JOIN_GAME');
  c.send('JOIN_GAME');
  await a.read('GAME_JOINED');
  const { game } = await a.read('GAME_JOINED');
  expect(game.players.map(p => p.name).sort()).toEqual(['Amy', 'Ben', 'Cleo']);
});

test('eight seats across workers: one discard, two gifts and a refresh between them', async () => {
  const people = ['Amy', 'Ben', 'Cleo', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal'];
  const clients = await Promise.all(people.map((name, i) => connect(i % 2, name)));
  const [a, b, c] = clients;
  a.send('CREATE_GAME');
  const host = await a.read('GAME_CREATED');
  gameCode = host.gameCode;
  for (const player of clients.slice(1)) {
    player.send('JOIN_GAME');
    await player.read('GAME_JOINED');
    await a.read('GAME_JOINED');
  }
  a.send('START_GAME');
  for (const player of clients) {
    await player.read('GAME_STARTED');
    player.send('HIDE_CARDS', { round: 1 });
    await a.read('GAME_UPDATED');
  }
  // A private draw is not a match target until it hits the discard pile.
  a.send('DRAW_CARD');
  const drawn = await a.read('CARD_DRAWN');
  expect(drawn.game.drawnCard.value).toBe('7');
  a.send('DISCARD_DRAWN');
  const { game } = await a.read('ACTION_PENDING');
  await b.read('ACTION_PENDING');
  const match = targetPlayerId => ({ targetPlayerId, targetCardIndex: 0, matchId: game.matchId });
  a.send('MATCH_DISCARD', match('Amy'));
  const entered = await a.read('MATCH_PENDING');
  expect(entered.game.matchRace.entered).toBe(true);
  b.send('MATCH_DISCARD', match('Ben'));
  c.send('MATCH_DISCARD', match('Cleo'));
  const results = await Promise.all(clients.map(client => client.read('MATCH_DISCARD_RESULT')));
  const won = results[0].game;
  expect(won.discardPile.at(-1)).toEqual({ value: '7', suit: '♠' });
  expect(won.handoff.winnerId).toBe('Amy');
  expect([...won.handoff.recipients].sort()).toEqual(['Ben', 'Cleo']);
  expect(won.players.map(p => p.cards.length)).toEqual([3,4,4,4,4,4,4,4]);
  expect(results.every(r => JSON.stringify(r.game) === JSON.stringify(won))).toBe(true);
  const [first, second] = won.handoff.recipients;
  a.send('GIVE_MATCH_CARD', { matchId: won.matchId, recipientId: first, cardIndex: 1 });
  const given = await a.read('MATCH_CARD_GIVEN');
  expect(given.game.handoff.recipients).toEqual([second]);
  a.ws.terminate();
  const resumed = await connect(1, 'Amy');
  resumed.send('RESUME', { token: host.token });
  expect((await resumed.read('GAME_UPDATED')).game).toEqual(given.game);
  resumed.send('GIVE_MATCH_CARD', { matchId: won.matchId, recipientId: second, cardIndex: 0 });
  const final = (await resumed.read('MATCH_CARD_GIVEN')).game;
  expect(final.players.map(p => p.cards.length)).toEqual([1,5,5,4,4,4,4,4]);
  expect(final.players.flatMap(p => p.cards).every(c => c === null)).toBe(true);
  expect(final.handoff).toBeNull();
  expect(final.pendingAction.type).toBe('peekOwn');
  resumed.send('PEEK_OWN_CARD', { cardIndex: 0 });
  expect((await resumed.read('CARD_PEEKED')).card).toEqual({ value: '3', suit: '♠' });
  b.send('MATCH_DISCARD', match('Ben'));
  expect((await b.read('ERROR')).message).toMatch(/pile changed/);
  b.send('MATCH_DISCARD', { ...match('Ben'), matchId: final.matchId });
  const next = (await b.read('MATCH_DISCARD_RESULT')).game;
  expect(next.players[1].cards).toHaveLength(4);
  expect(next.discardPile.at(-1)).toEqual({ value: '7', suit: '♥' });
});

test('refresh takes over one seat across workers and never repeats a hidden opening peek', async () => {
  const host = await connect(0, 'Amy');
  const guest = await connect(1, 'Ben');
  host.send('CREATE_GAME');
  const room = await host.read('GAME_CREATED');
  gameCode = room.gameCode;
  guest.send('JOIN_GAME');
  await host.read('GAME_JOINED');
  host.send('START_GAME');
  await host.read('GAME_STARTED');
  host.send('HIDE_CARDS', { round: 1 });
  const hidden = await host.read('GAME_UPDATED');
  const refreshed = await connect(1, 'Amy');
  refreshed.send('RESUME', { token: room.token });
  const restored = await refreshed.read('GAME_UPDATED');
  expect(restored.game).toEqual(hidden.game);
  expect(restored.game.players[0].memorized).toBe(true);
  expect(restored.game.players.flatMap(p => p.cards).filter(Boolean)).toEqual([]);
  expect((await host.read('GAME_LEFT')).message).toMatch(/another tab/);
  host.send('LEAVE_GAME');
  expect((await host.read('ERROR')).message).toMatch(/not in this game/);
  guest.send('HIDE_CARDS', { round: 1 });
  const playing = await refreshed.read('GAME_UPDATED');
  expect(playing.game.currentPlayerId).toBe('Amy');
  expect(playing.game.players).toHaveLength(2);
  refreshed.send('LEAVE_GAME');
  await refreshed.read('GAME_LEFT');
  refreshed.send('RESUME', { token: room.token });
  expect((await refreshed.read('GAME_LEFT')).message).toMatch(/expired/);
});

test('an empty worker cannot revive a seat after the recovery window', async () => {
  const a = await connect(0, 'Amy');
  a.send('CREATE_GAME');
  const room = await a.read('GAME_CREATED');
  gameCode = room.gameCode;
  a.ws.terminate();
  await once(a.ws, 'close');
  const returning = await connect(1, 'Amy');
  const now = Date.now.bind(Date);
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => now() + 6 * 60 * 1000);
  try {
    returning.send('RESUME', { token: room.token });
    expect((await returning.read('GAME_LEFT')).message).toMatch(/expired/);
  } finally {
    clock.mockRestore();
  }
});
