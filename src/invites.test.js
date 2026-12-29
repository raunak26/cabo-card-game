import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import CaboCardGame from './CaboCardGame';

const originalSocket = window.WebSocket;
let root, socket;
const button = text => Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === text);
const receive = message => act(() => socket.onmessage({ data: JSON.stringify(message) }));

function openMenu(url) {
  window.history.replaceState(null, '', url);
  act(() => root.render(<CaboCardGame/>));
  act(() => socket.onopen());
}

function enterLobby(type) {
  const { playerId, playerName } = JSON.parse(socket.send.mock.calls.at(-1)[0]);
  receive({ type, token: 'private-seat', game: {
    code: 'A12BCD', state: 'lobby', host: playerId,
    players: [{ id: playerId, name: playerName, isHost: true }]
  } });
}

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  socket = { readyState: 1, send: jest.fn(), close: jest.fn() };
  window.WebSocket = Object.assign(jest.fn(() => socket), { OPEN: 1 });
  navigator.clipboard = { writeText: jest.fn().mockResolvedValue(undefined) };
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(() => {
  act(() => root.unmount());
  sessionStorage.clear();
  jest.useRealTimers();
  document.body.replaceChildren();
  window.WebSocket = originalSocket;
  delete navigator.clipboard;
  delete global.IS_REACT_ACT_ENVIRONMENT;
});

function reloadTab(url = '/') {
  act(() => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement('div')));
  socket.send.mockClear();
  openMenu(url);
}

function openTurn() {
  jest.useFakeTimers();
  openMenu('/');
  act(() => document.querySelector('.roll').click());
  act(() => button('Create room').click());
  const { playerId } = JSON.parse(socket.send.mock.calls[0][0]);
  enterLobby('GAME_CREATED');
  const game = {
    code: 'A12BCD', state: 'playing', round: 1, turnId: 'first', currentPlayerId: playerId,
    players: [playerId, 'other'].map(id => ({ id, name: id, cards: [null, null, null, null] })),
    matchId: 'discard', discardPile: [{ value: '5', suit: '\u2660' }], deck: [null, null]
  };
  receive({ type: 'GAME_UPDATED', game });
  socket.send.mockClear();
  return game;
}

test('the deck and draw button share one retry and stop when a private draw arrives', () => {
  const game = openTurn();
  const deck = document.querySelector('button.pile');
  act(() => deck.click());
  expect(button('Drawing…').disabled).toBe(true);
  expect(button('Call Cabo').disabled).toBe(true);
  expect(deck.disabled).toBe(true);
  act(() => deck.click());
  expect(socket.send).toHaveBeenCalledTimes(1);
  act(() => jest.advanceTimersByTime(1500));
  expect(socket.send).toHaveBeenCalledTimes(2);
  for (const [raw] of socket.send.mock.calls) {
    expect(JSON.parse(raw)).toMatchObject({ type: 'DRAW_CARD', turnId: 'first' });
  }
  receive({ type: 'GAME_UPDATED', game: { ...game, drawnCard: { value: '4', suit: '\u2660' } } });
  act(() => jest.advanceTimersByTime(15000));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(document.querySelector('h2').textContent).toBe('You drew 4\u2660');
});

test('a draw clicked offline waits for resume and a race, then sends once', () => {
  const game = openTurn();
  act(() => socket.onclose());
  act(() => button('Draw card').click());
  expect(socket.send).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(500));
  act(() => socket.onopen());
  receive({ type: 'GAME_UPDATED', token: 'private-seat', game: {
    ...game, matchRace: { entered: false, remainingMs: 100 }
  } });
  act(() => jest.advanceTimersByTime(2000));
  expect(socket.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(socket.send.mock.calls[0][0]).type).toBe('RESUME');
  receive({ type: 'MATCH_DISCARD_RESULT', game: { ...game, matchId: 'new' } });
  expect(JSON.parse(socket.send.mock.calls[1][0])).toMatchObject({ type: 'DRAW_CARD', turnId: 'first' });
  receive({ type: 'GAME_UPDATED', game: { ...game, turnId: 'next' } });
  act(() => jest.advanceTimersByTime(20000));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(button('Draw card').disabled).toBe(false);
});

test('a draw confirmed by a resume snapshot is not retried', () => {
  const game = openTurn();
  act(() => button('Draw card').click());
  act(() => socket.onclose());
  act(() => jest.advanceTimersByTime(500));
  act(() => socket.onopen());
  receive({ type: 'GAME_UPDATED', token: 'private-seat', game: {
    ...game, drawnCard: { value: '3', suit: '\u2665' }
  } });
  act(() => jest.advanceTimersByTime(20000));
  expect(socket.send.mock.calls.map(([raw]) => JSON.parse(raw).type)).toEqual(['DRAW_CARD', 'RESUME']);
  expect(document.querySelector('h2').textContent).toBe('You drew 3\u2665');
});

test('no reply eventually offers a manual retry for this turn only', () => {
  openTurn();
  act(() => button('Draw card').click());
  act(() => jest.advanceTimersByTime(30000));
  expect(socket.send).toHaveBeenCalledTimes(3);
  act(() => button('Retry draw').click());
  expect(socket.send).toHaveBeenCalledTimes(4);
  expect(JSON.parse(socket.send.mock.calls[3][0]).turnId).toBe('first');
});

test('refresh restores the same private draw without storing cards or rejoining by name', () => {
  openMenu('/?room=A12BCD');
  act(() => document.querySelector('.roll').click());
  act(() => button('Join room').click());
  const { playerId } = JSON.parse(socket.send.mock.calls[0][0]);
  enterLobby('GAME_JOINED');
  const game = {
    code: 'A12BCD', state: 'playing', round: 1, currentPlayerId: playerId,
    players: [playerId, 'other'].map(id => ({ id, name: id, cards: [null, null, null, null] })),
    discardPile: [{ value: '6', suit: '\u2660' }], deck: [], drawnCard: { value: '3', suit: '\u2665' }
  };
  receive({ type: 'CARD_DRAWN', game });
  const seat = { playerId, gameCode: game.code, token: 'private-seat' };
  expect(JSON.parse(sessionStorage.getItem('cabo.seat'))).toEqual(seat);
  reloadTab();
  expect(button('Create room')).toBeUndefined();
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type: 'RESUME', ...seat });
  receive({ type: 'GAME_UPDATED', token: seat.token, game });
  expect(document.querySelector('h2').textContent).toBe('You drew 3\u2665');
  expect(document.querySelectorAll('[aria-label$="face down"]')).toHaveLength(8);
  receive({ type: 'GAME_LEFT' });
  reloadTab();
  expect(socket.send).not.toHaveBeenCalled();
  expect(button('Create room')).toBeDefined();
});

test('an expired seat clears recovery and another room invite is never overridden', () => {
  openResults();
  reloadTab('/?room=XYZ123');
  expect(socket.send).not.toHaveBeenCalled();
  expect(document.querySelector('.invite-code').textContent).toBe('XYZ123');
  reloadTab();
  expect(JSON.parse(socket.send.mock.calls[0][0]).type).toBe('RESUME');
  receive({ type: 'GAME_LEFT', message: 'This seat expired' });
  expect(document.querySelector('[role="alert"]').textContent).toBe('This seat expired');
  expect(sessionStorage.getItem('cabo.seat')).toBeNull();
  expect(button('Create room').disabled).toBe(false);
});

test('a network drop after a refresh retries the saved seat, not a fresh join', () => {
  const game = openResults();
  reloadTab();
  const resume = JSON.parse(socket.send.mock.calls[0][0]);
  act(() => socket.onclose());
  act(() => window.dispatchEvent(new Event('online')));
  act(() => socket.onopen());
  act(() => jest.advanceTimersByTime(1000));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(socket.send.mock.calls[1][0])).toEqual(resume);
  receive({ type: 'GAME_UPDATED', game, token: 'private-seat' });
  expect(button('Play again')).toBeDefined();
});

test('blocking tab storage does not break in-memory network recovery', () => {
  const storage = jest.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new Error('Storage blocked');
  });
  try {
    openResults();
    act(() => socket.onclose());
    act(() => jest.advanceTimersByTime(500));
    act(() => socket.onopen());
    expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({
      type: 'RESUME', gameCode: 'A12BCD', token: 'private-seat'
    });
  } finally {
    storage.mockRestore();
  }
});

function openResults() {
  jest.useFakeTimers();
  openMenu('/');
  act(() => document.querySelector('.roll').click());
  act(() => button('Create room').click());
  const { playerId } = JSON.parse(socket.send.mock.calls[0][0]);
  enterLobby('GAME_CREATED');
  const game = {
    code: 'A12BCD', state: 'finished', round: 1, results: [],
    players: Array.from({ length: 8 }, (_, i) => ({
      id: i === 0 ? playerId : String(i), name: 'Player ' + i, readyForRematch: i !== 0
    }))
  };
  receive({ type: 'GAME_UPDATED', game });
  socket.send.mockClear();
  return game;
}

test('one click at 7/8 retries a missing confirmation and stops on the new deal', () => {
  const game = openResults();
  act(() => button('Play again').click());
  const vote = expect.objectContaining({ type: 'PLAY_AGAIN', round: 1, gameCode: game.code });
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual(vote);
  expect(document.querySelector('.results .primary').disabled).toBe(true);
  receive({ type: 'GAME_UPDATED', game });
  expect(socket.send).toHaveBeenCalledTimes(1);
  act(() => jest.advanceTimersByTime(3000));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(socket.send.mock.calls[1][0])).toEqual(vote);
  receive({ type: 'GAME_STARTED', game: { ...game, state: 'memorizing', round: 2,
    players: game.players.map(p => ({ ...p, readyForRematch: false, cards: [null, null, null, null] })) } });
  act(() => jest.advanceTimersByTime(30000));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(button('Hide my cards')).toBeDefined();
});

test('a rematch click during a disconnect waits for seat recovery, then sends once', () => {
  const game = openResults();
  act(() => socket.onclose());
  act(() => button('Play again').click());
  expect(socket.send).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(500));
  act(() => socket.onopen());
  expect(JSON.parse(socket.send.mock.calls[0][0]).type).toBe('RESUME');
  expect(socket.send).toHaveBeenCalledTimes(1);
  receive({ type: 'GAME_UPDATED', game, token: 'private-seat' });
  expect(JSON.parse(socket.send.mock.calls[1][0])).toMatchObject({ type: 'PLAY_AGAIN', round: 1 });
  receive({ type: 'GAME_UPDATED', game: { ...game, players: game.players.map((p, i) => ({
    ...p, readyForRematch: i !== 1
  })) } });
  act(() => jest.advanceTimersByTime(30000));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(button('Waiting for players').disabled).toBe(true);
});

test('the lobby copies only the origin and room code, with a manual fallback', async () => {
  openMenu('/?source=chat#unused');
  act(() => document.querySelector('.roll').click());
  act(() => button('Create room').click());
  enterLobby('GAME_CREATED');
  const link = window.location.origin + '/?room=A12BCD';
  navigator.clipboard.writeText.mockRejectedValueOnce(new Error('blocked'));
  await act(async () => button('Copy room link').click());
  expect(document.querySelector('input[readonly]').value).toBe(link);
  await act(async () => button('Copy room link').click());
  expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(link);
  expect(button('Link copied!')).toBeDefined();
  await act(async () => document.querySelector('[title="Copy room code"]').click());
  expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('A12BCD');
});

test('an invite waits for a name, keeps the room on error, and clears it on success', () => {
  openMenu('/?room=a12bcd&source=chat');
  expect(document.querySelector('#code')).toBeNull();
  expect(document.querySelector('.invite-code').textContent).toBe('A12BCD');
  act(() => button('Join room').click());
  expect(socket.send).not.toHaveBeenCalled();
  act(() => document.querySelector('.roll').click());
  act(() => button('Join room').click());
  expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({
    type: 'JOIN_GAME', gameCode: 'A12BCD', playerName: document.querySelector('#player').value,
  });
  receive({ type: 'ERROR', message: 'Player name already taken' });
  expect(document.querySelector('[role="alert"]').textContent).toMatch(/already taken/);
  expect(window.location.search).toContain('room=');
  act(() => document.querySelector('.roll').click());
  act(() => button('Join room').click());
  expect(JSON.parse(socket.send.mock.calls[1][0]).gameCode).toBe('A12BCD');
  enterLobby('GAME_JOINED');
  expect(window.location.search).toBe('?source=chat');
  receive({ type: 'GAME_LEFT' });
  expect(button('Create room')).toBeDefined();
});

test('a malformed invite offers manual entry without sending a join', () => {
  openMenu('/?room=bad-code');
  expect(document.querySelector('[role="alert"]').textContent).toMatch(/Invalid room link/);
  expect(document.querySelector('#code').value).toBe('');
  expect(socket.send).not.toHaveBeenCalled();
});

test('back to menu dismisses the invite and keeps manual joining available', () => {
  openMenu('/?room=ABC123');
  act(() => button('Back to menu').click());
  expect(window.location.search).toBe('');
  act(() => button('Join with code').click());
  expect(document.querySelector('#code').value).toBe('');
});
