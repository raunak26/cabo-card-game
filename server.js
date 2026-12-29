// WebSocket server for the online Cabo card game.
// Run with: node server.js

const WebSocket = require('ws');
const { randomInt, randomUUID } = require('node:crypto');

const REJOIN_MS = 5 * 60 * 1000;

function roomCode() {
  return randomInt(36 ** 6).toString(36).padStart(6, '0').toUpperCase();
}

function validateEntry(message) {
  return typeof message.playerName === 'string' && message.playerName.trim().length > 0 &&
    message.playerName.length <= 20 && typeof message.playerId === 'string' &&
    /^[a-zA-Z0-9_-]{1,80}$/.test(message.playerId);
}

function send(client, message) {
  if (client.readyState === WebSocket.OPEN) {
    client.send(JSON.stringify(message));
  }
}

function sendError(client, message) {
  send(client, { type: 'ERROR', message });
}

function serializeGameForPlayer(game, viewerId) {
  const action = game.pendingAction;
  const { finalTurns, ...state } = game;
  return {
    ...state,
    caboTurnsRemaining: finalTurns.length,
    deck: game.deck.map(() => null),
    drawnCard: game.currentPlayerId === viewerId ? game.drawnCard : null,
    pendingAction: action && {
      ...action,
      selection: action.playerId === viewerId ? action.selection : null
    },
    players: game.players.map((player) => {
      // Action peeks are private events, not permanent visibility into a hand.
      const opening = game.state === 'memorizing' && player.id === viewerId && !player.memorized;
      return {
        ...player,
        cards: player.cards.map((card, i) =>
          game.state === 'finished' || (opening && i < 2) ? card : null
        )
      };
    })
  };
}

function createDeck() {
  const suits = ['♠', '♥', '♦', '♣'];
  const values = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const deck = [];

  suits.forEach((suit) => {
    values.forEach((value) => {
      deck.push({ suit, value });
    });
  });

  return shuffle(deck);
}

function shuffle(cards) {
  const deck = [...cards];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function drawFromDeck(game) {
  if (game.deck.length === 0 && game.discardPile.length > 1) {
    const topDiscard = game.discardPile.pop();
    game.deck = shuffle(game.discardPile);
    game.discardPile = [topDiscard];
  }

  return game.deck.pop() || null;
}

function calculateCardValue(card) {
  switch (card.value) {
    case 'A':
      return 1;
    case 'J':
      return 11;
    case 'Q':
      return 12;
    case 'K':
      return card.suit === '♥' || card.suit === '♦' ? -1 : 13;
    default:
      return Number.parseInt(card.value, 10);
  }
}

function calculateScore(cards) {
  return cards.reduce((total, card) => total + calculateCardValue(card), 0);
}

function getActionType(card) {
  if (!card) return null;
  if (card.value === '7' || card.value === '8') return 'peekOwn';
  if (card.value === '9' || card.value === '10') return 'peekOpponent';
  if (card.value === 'J' || card.value === 'Q') return 'blindSwitch';
  if (card.value === 'K' && (card.suit === '♠' || card.suit === '♣')) return 'guidedSwitch';
  return null;
}

function getPlayer(game, playerId) {
  return game.players.find((player) => player.id === playerId);
}

function isValidCardIndex(player, cardIndex) {
  return Number.isInteger(cardIndex) && cardIndex >= 0 && cardIndex < player.cards.length;
}

function isProtectedTarget(game, actorId, targetId) {
  return Boolean(game.caboCallerId && game.caboCallerId === targetId && actorId !== targetId);
}

function switchCards(player, opponent, selection) {
  const { playerCardIndex, opponentCardIndex } = selection;
  const own = player.cards[playerCardIndex];
  const other = opponent.cards[opponentCardIndex];
  player.cards[playerCardIndex] = other;
  opponent.cards[opponentCardIndex] = own;
}

// A room can be restored from JSON, so compare cards by rank and suit, not reference.
function refreshGuidedSelection(game) {
  const action = game.pendingAction;
  const selection = action?.selection;
  if (!selection) return;
  const find = (id, card) => getPlayer(game, id)?.cards.findIndex(
    candidate => candidate.value === card.value && candidate.suit === card.suit
  ) ?? -1;
  selection.playerCardIndex = find(action.playerId, selection.playerCard);
  selection.opponentCardIndex = find(selection.opponentId, selection.opponentCard);
  if (selection.playerCardIndex < 0 || selection.opponentCardIndex < 0) {
    completeTurn(game, action.playerId);
  }
}

function finishGame(game) {
  game.players.forEach((player) => {
    player.score = calculateScore(player.cards);
  });
  // Keep the original standings even if a player leaves the results screen.
  game.results = game.players.map(({ id, name, cards, score }) => ({
    id, name, cards, score,
    rank: 1 + game.players.filter((other) => other.score < score).length
  })).sort((a, b) => a.rank - b.rank);
  game.state = 'finished';
  game.currentPlayerId = null;
  game.drawnCard = null;
  game.pendingAction = null;
}

function completeTurn(game, completedPlayerId) {
  game.drawnCard = null;
  game.pendingAction = null;

  if (game.caboCallerId) {
    game.finalTurns = game.finalTurns.filter((id) => id !== completedPlayerId);
    if (!game.finalTurns.length) return finishGame(game);
    game.currentTurn = game.players.findIndex((player) => player.id === game.finalTurns[0]);
  } else {
    game.currentTurn = (game.currentTurn + 1) % game.players.length;
  }
  game.currentPlayerId = game.players[game.currentTurn].id;
}

class MoveError extends Error {}

function assertCurrentPlayerTurn(game, playerId) {
  if (!game || game.state !== 'playing') {
    throw new MoveError('Game is not currently playing');
  }

  if (game.currentPlayerId !== playerId) {
    throw new MoveError('Not your turn');
  }

}

function assertPendingAction(game, playerId, actionType) {
  if (!game || game.state !== 'playing') {
    throw new MoveError('Game is not currently playing');
  }

  if (!game.pendingAction || game.pendingAction.playerId !== playerId) {
    throw new MoveError('No action is waiting on you');
  }

  if (game.pendingAction.type !== actionType) {
    throw new MoveError('That move does not match the pending action');
  }

}

function createGame(code, hostId, hostName) {
  return {
    code,
    host: hostId,
    players: [
      {
        id: hostId,
        name: hostName,
        isHost: true,
        cards: [],
        score: 0,
        readyForRematch: false
      }
    ],
    state: 'lobby',
    currentTurn: 0,
    deck: [],
    discardPile: [],
    round: 0,
    results: [],
    drawnCard: null,
    currentPlayerId: null,
    caboCallerId: null,
    finalTurns: [],
    pendingAction: null
  };
}

function startRound(game, newDeck) {
  game.round += 1;
  game.state = 'memorizing';
  game.results = [];
  game.deck = newDeck();
  game.discardPile = [];
  game.currentTurn = 0;
  game.currentPlayerId = null;
  game.drawnCard = null;
  game.caboCallerId = null;
  game.finalTurns = [];
  game.pendingAction = null;
  for (const player of game.players) {
    player.memorized = false;
    player.readyForRematch = false;
    player.score = 0;
    player.cards = Array.from({ length: 4 }, () => drawFromDeck(game));
  }
  return { type: 'GAME_STARTED' };
}

function returnToLobby(game) {
  const players = game.players;
  Object.assign(game, createGame(game.code, game.host, players[0].name), { players, round: game.round });
  for (const player of players) {
    player.memorized = false;
    player.cards = [];
    player.score = 0;
    player.readyForRematch = false;
  }
}

function updateRoster(game, newDeck, event) {
  if (game.state === 'memorizing' && game.players.every((p) => p.memorized)) {
    game.state = 'playing';
    game.currentPlayerId = game.players[0].id;
    game.discardPile.push(drawFromDeck(game));
  }
  if (game.state === 'finished' && game.players.every((p) => p.readyForRematch)) {
    if (game.players.length >= 2) return startRound(game, newDeck);
    returnToLobby(game);
  }
  return { type: event };
}

function removePlayer(game, playerId, newDeck) {
  const leavingIndex = game.players.findIndex((player) => player.id === playerId);
  game.players = game.players.filter((player) => player.id !== playerId);

  if (game.players.length === 0) {
    return { type: 'PLAYER_LEFT' };
  }

  if (game.host === playerId) {
    game.host = game.players[0].id;
    game.players[0].isHost = true;
  }

  if ((game.state === 'playing' || game.state === 'memorizing') && game.players.length === 1) {
    returnToLobby(game);
  } else if (game.state === 'playing') {
    if (game.currentPlayerId === playerId) {
      // The next seat has shifted into the departing player's position.
      game.currentTurn = leavingIndex - 1;
      completeTurn(game, playerId);
    } else {
      game.currentTurn = game.players.findIndex((player) => player.id === game.currentPlayerId);
      game.finalTurns = game.finalTurns.filter((id) => id !== playerId);
      refreshGuidedSelection(game);
    }
  }

  return updateRoster(game, newDeck, 'PLAYER_LEFT');
}

// Apply one command synchronously, independent of where the players are connected.
function applyMove(game, message, newDeck = createDeck) {
  switch (message.type) {
    case 'JOIN_GAME': {
      if (!game) {
        throw new MoveError('Game not found');
      }

      if (game.state !== 'lobby') {
        throw new MoveError('Game already started');
      }

      if (game.players.length >= 8) {
        throw new MoveError('Game is full');
      }

      if (game.players.some((player) => player.name === message.playerName || player.id === message.playerId)) {
        throw new MoveError('Player name already taken');
      }

      game.players.push({
        id: message.playerId,
        name: message.playerName,
        isHost: false,
        cards: [],
        score: 0,
        readyForRematch: false
      });

      return { type: 'GAME_JOINED' };
    }

    case 'START_GAME': {
      if (game?.state !== 'lobby') {
        throw new MoveError('Start a game from the lobby');
      }

      if (game.host !== message.playerId) {
        throw new MoveError('Only the host can start the game');
      }

      if (game.players.length < 2) {
        throw new MoveError('Need at least 2 players');
      }

      return startRound(game, newDeck);
    }

    case 'HIDE_CARDS': {
      if (game?.state !== 'memorizing' || message.round !== game.round) {
        throw new MoveError('The opening peek is over');
      }
      getPlayer(game, message.playerId).memorized = true;
      return updateRoster(game, newDeck, 'GAME_UPDATED');
    }

    case 'PLAY_AGAIN': {
      // A retried vote may arrive after the next deal. Acknowledge it with
      // the sender's current view, without mutating or rebroadcasting the game.
      if (Number.isInteger(message.round) && message.round < game.round) return null;
      if (message.round !== undefined && message.round !== game.round) {
        throw new MoveError('Invalid rematch round');
      }
      if (game?.state !== 'finished') {
        throw new MoveError('Finish the current round first');
      }
      const player = getPlayer(game, message.playerId);
      if (player.readyForRematch) return null;
      player.readyForRematch = true;
      return updateRoster(game, newDeck, 'GAME_UPDATED');
    }

    case 'DRAW_CARD': {
      assertCurrentPlayerTurn(game, message.playerId);

      if (game.pendingAction) {
        throw new MoveError('Resolve the pending action first');
      }

      if (game.drawnCard) {
        throw new MoveError('Already drew a card this turn');
      }

      const card = drawFromDeck(game);
      if (!card) {
        throw new MoveError('No cards left to draw');
      }

      game.drawnCard = card;
      return { type: 'CARD_DRAWN', playerId: message.playerId };
    }

    case 'REPLACE_CARD': {
      assertCurrentPlayerTurn(game, message.playerId);

      if (game.pendingAction || !game.drawnCard) {
        throw new MoveError('Draw a card before replacing one');
      }

      const player = getPlayer(game, message.playerId);
      if (!player || !isValidCardIndex(player, message.cardIndex)) {
        throw new MoveError('Invalid card selection');
      }

      const oldCard = player.cards[message.cardIndex];
      player.cards[message.cardIndex] = game.drawnCard;
      game.discardPile.push(oldCard);
      completeTurn(game, message.playerId);
      return {
        type: 'CARD_REPLACED',
        playerId: message.playerId,
        cardIndex: message.cardIndex
      };
    }

    case 'DISCARD_DRAWN': {
      assertCurrentPlayerTurn(game, message.playerId);

      if (game.pendingAction || !game.drawnCard) {
        throw new MoveError('Draw a card before discarding one');
      }

      const discardedCard = game.drawnCard;
      const actionType = getActionType(discardedCard);
      game.discardPile.push(discardedCard);
      game.drawnCard = null;

      if (!actionType) {
        completeTurn(game, message.playerId);
        return { type: 'CARD_DISCARDED' };
      }

      game.pendingAction = {
        playerId: message.playerId,
        type: actionType,
        card: discardedCard,
        selection: null
      };
      return { type: 'ACTION_PENDING' };
    }

    case 'SKIP_ACTION': {
      if (!game?.pendingAction || game.pendingAction.playerId !== message.playerId) {
        throw new MoveError('No action is waiting on you');
      }

      completeTurn(game, message.playerId);
      return { type: 'ACTION_COMPLETED' };
    }

    case 'CALL_CABO': {
      assertCurrentPlayerTurn(game, message.playerId);

      if (game.drawnCard || game.pendingAction) {
        throw new MoveError('Call Cabo before drawing');
      }

      if (game.caboCallerId) {
        throw new MoveError('Cabo already called');
      }

      game.caboCallerId = message.playerId;
      // Keep the original order even if the caller or another player disconnects.
      game.finalTurns = game.players.slice(game.currentTurn + 1)
        .concat(game.players.slice(0, game.currentTurn))
        .map((player) => player.id);
      return {
        type: 'CABO_CALLED',
        callerName: getPlayer(game, message.playerId)?.name || 'A player'
      };
    }

    case 'PEEK_OWN_CARD': {
      assertPendingAction(game, message.playerId, 'peekOwn');

      const player = getPlayer(game, message.playerId);
      if (!player || !isValidCardIndex(player, message.cardIndex)) {
        throw new MoveError('Invalid card selection');
      }

      const card = player.cards[message.cardIndex];
      completeTurn(game, message.playerId);
      return {
        type: 'CARD_PEEKED',
        card,
        cardIndex: message.cardIndex
      };
    }

    case 'PEEK_OPPONENT_CARD': {
      assertPendingAction(game, message.playerId, 'peekOpponent');

      const opponent = getPlayer(game, message.opponentId);
      if (!opponent || opponent.id === message.playerId || !isValidCardIndex(opponent, message.cardIndex)) {
        throw new MoveError('Invalid opponent card selection');
      }

      if (isProtectedTarget(game, message.playerId, message.opponentId)) {
        throw new MoveError('That player called Cabo, so their cards are protected');
      }

      const card = opponent.cards[message.cardIndex];
      completeTurn(game, message.playerId);
      return {
        type: 'OPPONENT_CARD_PEEKED',
        card,
        cardIndex: message.cardIndex,
        opponentId: message.opponentId
      };
    }

    case 'SWITCH_CARDS': {
      assertPendingAction(game, message.playerId, 'blindSwitch');

      const player = getPlayer(game, message.playerId);
      const opponent = getPlayer(game, message.opponentId);
      if (
        !player ||
        !opponent ||
        player === opponent ||
        !isValidCardIndex(player, message.playerCardIndex) ||
        !isValidCardIndex(opponent, message.opponentCardIndex)
      ) {
        throw new MoveError('Invalid card selection');
      }

      if (isProtectedTarget(game, message.playerId, message.opponentId)) {
        throw new MoveError('That player called Cabo, so their cards are protected');
      }

      switchCards(player, opponent, message);
      completeTurn(game, message.playerId);
      return { type: 'CARDS_SWITCHED' };
    }

    case 'GUIDED_PEEK': {
      assertPendingAction(game, message.playerId, 'guidedSwitch');
      if (game.pendingAction.selection) {
        throw new MoveError('Decide whether to switch the inspected cards');
      }

      const player = getPlayer(game, message.playerId);
      const opponent = getPlayer(game, message.opponentId);
      if (
        !player ||
        !opponent ||
        player === opponent ||
        !isValidCardIndex(player, message.playerCardIndex) ||
        !isValidCardIndex(opponent, message.opponentCardIndex)
      ) {
        throw new MoveError('Invalid card selection');
      }

      if (isProtectedTarget(game, message.playerId, message.opponentId)) {
        throw new MoveError('That player called Cabo, so their cards are protected');
      }

      game.pendingAction.selection = {
        playerCard: player.cards[message.playerCardIndex],
        opponentCard: opponent.cards[message.opponentCardIndex],
        playerCardIndex: message.playerCardIndex,
        opponentId: message.opponentId,
        opponentCardIndex: message.opponentCardIndex
      };

      return {
        type: 'GUIDED_CARDS_PEEKED',
        ...game.pendingAction.selection
      };
    }

    case 'COMPLETE_GUIDED_SWITCH': {
      assertPendingAction(game, message.playerId, 'guidedSwitch');

      const selection = game.pendingAction.selection;
      if (!selection) {
        throw new MoveError('Choose cards to inspect before completing the guided switch');
      }

      const player = getPlayer(game, message.playerId);
      const opponent = getPlayer(game, selection.opponentId);
      if (
        !player ||
        !opponent ||
        !isValidCardIndex(player, selection.playerCardIndex) ||
        !isValidCardIndex(opponent, selection.opponentCardIndex)
      ) {
        throw new MoveError('Selected cards are no longer available');
      }

      if (isProtectedTarget(game, message.playerId, selection.opponentId)) {
        throw new MoveError('That player called Cabo, so their cards are protected');
      }

      if (message.shouldSwitch) {
        switchCards(player, opponent, selection);
      }

      completeTurn(game, message.playerId);
      return { type: message.shouldSwitch ? 'CARDS_SWITCHED' : 'ACTION_COMPLETED' };
    }

    case 'MATCH_DISCARD': {
      if (!game || game.state !== 'playing') {
        throw new MoveError('Game is not currently playing');
      }

      const actor = getPlayer(game, message.playerId);
      const target = getPlayer(game, message.targetPlayerId);
      const topDiscard = game.discardPile[game.discardPile.length - 1];
      if (!actor || !target || !topDiscard) {
        throw new MoveError('Cannot match the discard pile right now');
      }

      if (!isValidCardIndex(target, message.targetCardIndex)) {
        throw new MoveError('Invalid target card');
      }

      if (isProtectedTarget(game, message.playerId, message.targetPlayerId)) {
        throw new MoveError('That player called Cabo, so their cards are protected');
      }

      const targetCard = target.cards[message.targetCardIndex];
      const success = targetCard.value === topDiscard.value;
      let resultMessage;

      if (success && target.id === actor.id) {
        const [discarded] = actor.cards.splice(message.targetCardIndex, 1);
        game.discardPile.push(discarded);
        resultMessage = `${actor.name} correctly discarded their own ${discarded.value}.`;
      } else if (success) {
        if (!isValidCardIndex(actor, message.giveCardIndex)) {
          throw new MoveError('Choose one of your cards to give them');
        }

        const [discarded] = target.cards.splice(message.targetCardIndex, 1);
        const [givenCard] = actor.cards.splice(message.giveCardIndex, 1);
        target.cards.push(givenCard);
        game.discardPile.push(discarded);
        resultMessage = `${actor.name} correctly discarded ${target.name}'s ${discarded.value} and gave them a card.`;
      } else {
        const penaltyCard = drawFromDeck(game);
        if (penaltyCard) {
          actor.cards.push(penaltyCard);
        }
        resultMessage = `${actor.name} guessed wrong and took a penalty card.`;
      }

      if (success) refreshGuidedSelection(game);
      return {
        type: 'MATCH_DISCARD_RESULT',
        playerId: message.playerId,
        targetPlayerId: message.targetPlayerId,
        success,
        message: resultMessage
      };
    }

    case 'LEAVE_GAME':
      return removePlayer(game, message.playerId, newDeck);

    default:
      throw new MoveError('Unknown message type');
  }
}

function view(game, playerId, event, actorId) {
  if (actorId !== playerId) {
    if (event.type === 'GUIDED_CARDS_PEEKED') return null;
    if (['CARD_PEEKED', 'OPPONENT_CARD_PEEKED'].includes(event.type)) event = { type: 'GAME_UPDATED' };
  }
  return { ...event, game: serializeGameForPlayer(game, playerId) };
}

function createServer({ port = 8080, newDeck = createDeck, timeoutMs = REJOIN_MS } = {}) {
  const server = new WebSocket.Server({ port, maxPayload: 4096 });
  const games = new Map();
  const clients = new Map();
  const sessions = new Map();
  function broadcast(game, event, actorId) {
    for (const [socket, seat] of clients) {
      if (seat.game !== game) continue;
      const payload = view(game, seat.playerId, event, actorId);
      if (payload) send(socket, payload);
    }
  }
  function attach(ws, seat, type) {
    clearTimeout(seat.timer);
    if (seat.ws) {
      clients.delete(seat.ws);
      send(seat.ws, { type: 'GAME_LEFT', message: 'Your seat is open in another tab.' });
    }
    seat.ws = ws;
    clients.set(ws, seat);
    sessions.set(seat.token, seat);
    send(ws, { ...view(seat.game, seat.playerId, { type }, seat.playerId),
      gameCode: seat.game.code, token: seat.token });
  }
  function leave(seat) {
    clearTimeout(seat.timer);
    clients.delete(seat.ws);
    sessions.delete(seat.token);
    const { game, playerId } = seat;
    const event = removePlayer(game, playerId, newDeck);
    if (game.players.length) broadcast(game, event, playerId);
    else games.delete(game.code);
  }
  server.on('connection', (ws) => {
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      const seat = clients.get(ws);
      if (!seat) return;
      clients.delete(ws);
      seat.ws = null;
      seat.timer = setTimeout(() => leave(seat), timeoutMs);
      seat.timer.unref();
    });
    ws.on('message', data => {
      try {
        const message = JSON.parse(data);
        const { type, playerId, gameCode, playerName } = message;
        const seat = clients.get(ws);
        if (type === 'RESUME' && !seat) {
          const saved = sessions.get(message.token);
          if (!saved || saved.game.code !== gameCode || saved.playerId !== playerId) {
            return send(ws, { type: 'GAME_LEFT', message: 'This seat expired' });
          }
          return attach(ws, saved, 'GAME_UPDATED');
        }
        if (type === 'CREATE_GAME' || type === 'JOIN_GAME') {
          if (seat || !validateEntry(message)) throw new MoveError('Enter a name and leave any existing game first');
          if (type === 'CREATE_GAME') {
            let code;
            do { code = roomCode(); } while (games.has(code));
            const game = createGame(code, playerId, playerName);
            games.set(code, game);
            return attach(ws, { game, playerId, token: randomUUID() }, 'GAME_CREATED');
          }
        } else if (!seat || seat.playerId !== playerId || seat.game.code !== gameCode) {
          throw new MoveError('You are not in this game');
        }
        if (type === 'LEAVE_GAME') {
          leave(seat);
          return send(ws, { type: 'GAME_LEFT' });
        }
        const game = games.get(gameCode);
        const event = applyMove(game, message, newDeck);
        if (!event) return send(ws, view(game, playerId, { type: 'GAME_UPDATED' }, playerId));
        broadcast(game, event, playerId);
        if (type === 'JOIN_GAME') attach(ws, { game, playerId, token: randomUUID() }, 'GAME_JOINED');
      } catch (error) {
        sendError(ws, error instanceof MoveError ? error.message : 'Invalid message');
      }
    });
  });
  server.on('close', () => {
    for (const seat of sessions.values()) clearTimeout(seat.timer);
    sessions.clear();
  });
  return server;
}

if (require.main === module) {
  createServer().on('listening', () => console.log('Cabo WebSocket server running on ws://localhost:8080'));
}

module.exports = { createServer, roomCode, validateEntry, createGame, applyMove, MoveError, view, REJOIN_MS };
