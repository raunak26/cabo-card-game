const { randomUUID } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { roomCode, validateEntry, createGame, applyMove, resolveMatch, MoveError, view, REJOIN_MS } = require('./server');

const TTL = 3600;
// Allow in-flight writes to reach the log without extending the entry deadline.
const SETTLE_MS = 100;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const codePattern = /^[0-9A-Z]{6}$/;

// Each worker follows the room's private log with its own cursor. A snapshot
// contains everything needed to resume, even after older entries expire.
class Room {
  constructor(code, queue) {
    this.topic = 'cabo1-' + code;
    this.queue = queue;
    this.group = randomUUID();
    this.seats = new Set();
    this.latest = null;
    this.work = Promise.resolve();
  }

  run(fn) {
    const result = this.work.then(fn);
    this.work = result.catch(() => {});
    return result;
  }

  async sync(proposalId) {
    let committed = false;
    let more;
    do {
      const updates = [];
      const result = await this.queue.receive(this.topic, this.group, item => {
        updates.push(item);
      }, { limit: 10 });
      more = result.ok && updates.length === 10;
      for (const item of updates.sort((a, b) => a.version - b.version)) {
        if (item.id === proposalId) committed = true;
        if (item.version <= (this.latest?.version ?? 0)) continue;
        this.latest = item;
        for (const seat of this.seats) {
          if (!member(item, seat)) {
            seat.detach();
            const replaced = item.sessions.some(s => s.id === seat.id);
            seat.send({ type: 'GAME_LEFT', message: replaced ? 'Your seat is open in another tab.' : undefined });
          } else if (item.event) {
            const payload = view(item.game, seat.id, item.event, item.actor);
            if (payload) seat.send(payload);
          }
        }
      }
    } while (more);
    return committed;
  }

  async commit(change) {
    await this.sync();
    for (let attempt = 0; attempt < 12; attempt++) {
      const prev = this.latest;
      const next = change(JSON.parse(JSON.stringify(prev)));
      if (!next) return;
      next.version = (prev?.version ?? 0) + 1;
      next.id = randomUUID();
      // Concurrent proposals for a version share an idempotency key. The queue
      // deduplicates asynchronously: only act on the winner read back, not send().
      await this.queue.send(this.topic, next, {
        retentionSeconds: TTL, idempotencyKey: this.topic + '-' + next.version
      });
      for (let n = 0; n < 12; n++) {
        if (await this.sync(next.id)) return;
        if (this.latest !== prev) break;
        await pause(100);
      }
      if (this.latest === prev) throw new Error('Room update timed out');
    }
    throw new MoveError('The table changed. Try again.');
  }
}

function member(snapshot, seat) {
  return snapshot?.sessions.find(s => s.id === seat.id && s.token === seat.token && s.connection === seat.connection);
}

function remove(snapshot, id) {
  snapshot.sessions = snapshot.sessions.filter(s => s.id !== id);
  snapshot.actor = id;
  snapshot.event = applyMove(snapshot.game, { type: 'LEAVE_GAME', playerId: id });
}

function attachRooms(server, queue, { pollMs, heartbeatMs = 25000, timeoutMs = REJOIN_MS + heartbeatMs, newDeck } = {}) {
  const rooms = new Map();
  const wss = new WebSocketServer({
    server, maxPayload: 4096,
    verifyClient: ({ origin, req }) => !origin || origin === 'https://' + req.headers.host
  });

  function schedule(room) {
    if (room.timer || !room.seats.size) return;
    const game = room.latest.game;
    const interval = pollMs ?? (game.state === 'playing' ? 100 : 600);
    const delay = game.matchRace
      ? Math.min(interval, Math.max(0, game.matchRace.closesAt + SETTLE_MS - Date.now()))
      : interval;
    room.timer = setTimeout(async () => {
      try {
        await room.run(async () => {
          if (!room.seats.size) return;
          await room.sync();
          const now = Date.now();
          const race = room.latest.game.matchRace;
          if (race && now >= race.closesAt + SETTLE_MS) {
            await room.commit(state => {
              const event = resolveMatch(state.game, now - SETTLE_MS);
              if (!event) return;
              state.event = event;
              state.actor = event.playerId;
              return state;
            });
          }
          if (now < room.nextHeartbeat) return;
          room.nextHeartbeat = now + heartbeatMs;
          await room.commit(state => {
            if (!room.seats.size) return;
            state.event = null;
            for (const seat of room.seats) {
              const session = member(state, seat);
              if (session) session.seen = now;
            }
            for (const session of state.sessions) {
              if (now - session.seen > timeoutMs) remove(state, session.id);
            }
            return state;
          });
        });
      } catch (err) {
        console.error('Room sync failed', err.name);
        for (const seat of room.seats) seat.ws.close(1011, 'Reconnecting');
      } finally {
        room.timer = null;
        schedule(room);
      }
    }, delay);
    room.timer.unref();
  }

  wss.on('connection', ws => {
    const seat = {
      ws,
      connection: randomUUID(),
      send(payload) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
      },
      detach() {
        const room = seat.room;
        if (!room) return;
        room.seats.delete(seat);
        seat.room = null;
        if (!room.seats.size && !room.pending) rooms.delete(room.code);
      }
    };

    async function enter(message) {
      const create = message.type === 'CREATE_GAME';
      const resume = message.type === 'RESUME';
      const code = create ? roomCode() : message.gameCode;
      if (seat.room || typeof code !== 'string' || !codePattern.test(code) ||
          (!resume && !validateEntry(message))) throw new MoveError('Invalid room or player');
      seat.id = message.playerId;
      seat.token = resume ? message.token : randomUUID();
      let room = rooms.get(code);
      if (!room) {
        room = new Room(code, queue);
        room.code = code;
        room.pending = 0;
        room.nextHeartbeat = Date.now() + heartbeatMs;
        rooms.set(code, room);
      }
      room.pending++;
      try {
        await room.run(async () => {
          await room.commit(state => {
            const session = { id: seat.id, token: seat.token, connection: seat.connection, seen: Date.now() };
            if (create) {
              if (state) throw new MoveError('Room code in use. Please try again.');
              return { game: createGame(code, seat.id, message.playerName),
                sessions: [session], actor: seat.id, event: { type: 'GAME_CREATED' } };
            }
            if (!state?.sessions.length) throw new MoveError('Game not found');
            if (resume) {
              // A reload may connect before its previous socket closes. Only the
              // latest connection can make moves or renew the seat's heartbeat.
              const current = state.sessions.find(s => s.id === seat.id && s.token === seat.token);
              if (!current || session.seen - current.seen > timeoutMs) throw new MoveError('This seat expired');
              Object.assign(current, session);
              state.event = null;
            } else {
              state.event = applyMove(state.game, message);
              state.actor = seat.id;
              state.sessions.push(session);
            }
            return state;
          });
          if (!member(room.latest, seat)) throw new MoveError('This seat expired');
          if (ws.readyState !== WebSocket.OPEN) return;
          seat.room = room;
          room.seats.add(seat);
          const type = create ? 'GAME_CREATED' : resume ? 'GAME_UPDATED' : 'GAME_JOINED';
          seat.send({ ...view(room.latest.game, seat.id, { type }, seat.id), token: seat.token, gameCode: code });
          schedule(room);
        });
      } finally {
        room.pending--;
        if (!room.seats.size && !room.pending) rooms.delete(code);
      }
    }

    async function handle(message, receivedAt) {
      if (['CREATE_GAME', 'JOIN_GAME', 'RESUME'].includes(message.type)) return enter(message);
      const room = seat.room;
      if (!room || message.playerId !== seat.id || message.gameCode !== room.code) {
        throw new MoveError('You are not in this game');
      }
      const original = room.latest;
      // The draw has already been committed and broadcast by this worker.
      // A retry needs only the owner's private view, not another queue poll.
      if (message.type === 'DRAW_CARD' && original.game.drawnCard &&
          original.game.currentPlayerId === seat.id && original.game.turnId === message.turnId &&
          member(original, seat)) {
        seat.send(view(original.game, seat.id, { type: 'GAME_UPDATED' }, seat.id));
        return;
      }
      await room.run(() => room.commit(state => {
        const session = member(state, seat);
        if (!session) throw new MoveError('This seat expired');
        if (message.type === 'LEAVE_GAME') {
          remove(state, seat.id);
        } else {
          // The game validates pile and turn IDs independently of unrelated
          // table changes. Position-based plays still require a fresh snapshot.
          const scopedDraw = message.type === 'DRAW_CARD' && typeof message.turnId === 'string';
          if (!scopedDraw && !['HIDE_CARDS', 'PLAY_AGAIN', 'MATCH_DISCARD'].includes(message.type) &&
              JSON.stringify(state.game) !== JSON.stringify(original.game)) {
            throw new MoveError('The table changed. Check your cards and try again.');
          }
          session.seen = Date.now();
          state.actor = seat.id;
          state.event = applyMove(state.game, message, newDeck, receivedAt);
          if (!state.event) {
            seat.send(view(state.game, seat.id, { type: 'GAME_UPDATED' }, seat.id));
            return;
          }
        }
        return state;
      }));
    }

    let inFlight;
    ws.on('message', async data => {
      const receivedAt = Date.now();
      let message;
      try {
        message = JSON.parse(data);
        if (inFlight) {
          if (message?.type === 'DRAW_CARD' && inFlight.type === 'DRAW_CARD' &&
              message.turnId === inFlight.turnId) return;
          // sync() may publish the draw before the previous commit returns.
          // Queue one follow-up behind it; room.run still checks the snapshot.
          const game = seat.room?.latest.game;
          const afterDraw = inFlight.type === 'DRAW_CARD' && game?.drawnCard &&
            game.currentPlayerId === seat.id && ['REPLACE_CARD', 'DISCARD_DRAWN', 'MATCH_DISCARD'].includes(message?.type);
          if (!afterDraw) return seat.send({ type: 'ERROR', message: 'Wait for your last move to finish.' });
        }
        inFlight = message;
        await handle(message, receivedAt);
      } catch (err) {
        if (!(err instanceof MoveError)) console.error('Room request failed', err.name, err.statusCode);
        if (message?.type === 'RESUME' && !(err instanceof MoveError)) {
          ws.close(1011, 'Reconnecting');
          return;
        }
        seat.send({
          type: message?.type === 'RESUME' && err instanceof MoveError ? 'GAME_LEFT' : 'ERROR',
          message: err instanceof MoveError ? err.message : 'Cannot update the table. Try again.'
        });
      } finally {
        if (inFlight === message) inFlight = undefined;
      }
    });
    ws.on('close', seat.detach);
    ws.on('error', () => ws.terminate());
  });
  return wss;
}

module.exports = { attachRooms };
