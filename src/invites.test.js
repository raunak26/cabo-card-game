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
  document.body.replaceChildren();
  window.WebSocket = originalSocket;
  delete navigator.clipboard;
  delete global.IS_REACT_ACT_ENVIRONMENT;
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
