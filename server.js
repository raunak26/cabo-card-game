// WebSocket server for the online Cabo card game.
// Run with: node server.js

const WebSocket = require('ws');

const games = new Map();
const clients = new Map(); // Map<WebSocket, { playerId, gameCode }>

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

function broadcastGame(gameCode, type, game, extra = {}, excludeClient = null) {
  clients.forEach((clientInfo, client) => {
    if (
      clientInfo.gameCode === gameCode &&
      client !== excludeClient &&
      client.readyState === WebSocket.OPEN
    ) {
      const resolvedExtra = typeof extra === 'function' ? extra(clientInfo.playerId) : extra;
      send(client, {
        type,
        game: serializeGameForPlayer(game, clientInfo.playerId),
        ...resolvedExtra
      });
    }
  });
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
    const j = Math.floor(Math.random() * (i + 1));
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

// Matching is legal during a guided preview. Never swap a different card
// just because it moved into one of the selected slots.
function refreshGuidedSelection(game) {
  const action = game.pendingAction;
  const selection = action?.selection;
  if (!selection) return;
  selection.playerCardIndex = getPlayer(game, action.playerId).cards.indexOf(selection.playerCard);
  selection.opponentCardIndex = getPlayer(game, selection.opponentId)?.cards.indexOf(selection.opponentCard) ?? -1;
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

function assertCurrentPlayerTurn(client, game, playerId) {
  if (!game || game.state !== 'playing') {
    sendError(client, 'Game is not currently playing');
    return false;
  }

  if (game.currentPlayerId !== playerId) {
    sendError(client, 'Not your turn');
    return false;
  }

  return true;
}

function assertPendingAction(client, game, playerId, actionType) {
  if (!game || game.state !== 'playing') {
    sendError(client, 'Game is not currently playing');
    return false;
  }

  if (!game.pendingAction || game.pendingAction.playerId !== playerId) {
    sendError(client, 'No action is waiting on you');
    return false;
  }

  if (game.pendingAction.type !== actionType) {
    sendError(client, 'That move does not match the pending action');
    return false;
  }

  return true;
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
  broadcastGame(game.code, 'GAME_STARTED', game);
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
  broadcastGame(game.code, event, game);
}

function removeClientFromGame(ws, newDeck) {
  const clientInfo = clients.get(ws);
  if (!clientInfo) return;
  clients.delete(ws);

  const game = games.get(clientInfo.gameCode);
  if (!game) return;

  const leavingIndex = game.players.findIndex((player) => player.id === clientInfo.playerId);
  game.players = game.players.filter((player) => player.id !== clientInfo.playerId);

  if (game.players.length === 0) {
    games.delete(clientInfo.gameCode);
    return;
  }

  if (game.host === clientInfo.playerId) {
    game.host = game.players[0].id;
    game.players[0].isHost = true;
  }

  if ((game.state === 'playing' || game.state === 'memorizing') && game.players.length === 1) {
    returnToLobby(game);
  } else if (game.state === 'playing') {
    if (game.currentPlayerId === clientInfo.playerId) {
      // The next seat has shifted into the departing player's position.
      game.currentTurn = leavingIndex - 1;
      completeTurn(game, clientInfo.playerId);
    } else {
      game.currentTurn = game.players.findIndex((player) => player.id === game.currentPlayerId);
      game.finalTurns = game.finalTurns.filter((id) => id !== clientInfo.playerId);
      refreshGuidedSelection(game);
    }
  }

  updateRoster(game, newDeck, 'PLAYER_LEFT');
}

function handleConnection(ws, newDeck) {
  ws.on('message', (data) => {
    try {
      const message = JSON.parse(data);
      const game = message.gameCode ? games.get(message.gameCode) : null;
      const member = clients.get(ws);
      if (message.type === 'CREATE_GAME' || message.type === 'JOIN_GAME') {
        if (member || !message.playerId || !message.playerName) {
          return sendError(ws, 'Enter a name and leave any existing game first');
        }
      } else if (!member || member.playerId !== message.playerId || member.gameCode !== message.gameCode) {
        return sendError(ws, 'You are not in this game');
      }

      switch (message.type) {
        case 'CREATE_GAME': {
          const code = Math.random().toString(36).substring(2, 8).toUpperCase();
          const newGame = createGame(code, message.playerId, message.playerName);
          games.set(code, newGame);
          clients.set(ws, { playerId: message.playerId, gameCode: code });
          send(ws, {
            type: 'GAME_CREATED',
            gameCode: code,
            game: serializeGameForPlayer(newGame, message.playerId)
          });
          break;
        }

        case 'JOIN_GAME': {
          if (!game) {
            sendError(ws, 'Game not found');
            break;
          }

          if (game.state !== 'lobby') {
            sendError(ws, 'Game already started');
            break;
          }

          if (game.players.length >= 8) {
            sendError(ws, 'Game is full');
            break;
          }

          if (game.players.some((player) => player.name === message.playerName || player.id === message.playerId)) {
            sendError(ws, 'Player name already taken');
            break;
          }

          game.players.push({
            id: message.playerId,
            name: message.playerName,
            isHost: false,
            cards: [],
            score: 0,
            readyForRematch: false
          });

          clients.set(ws, { playerId: message.playerId, gameCode: message.gameCode });
          broadcastGame(message.gameCode, 'GAME_JOINED', game);
          break;
        }

        case 'START_GAME': {
          if (game?.state !== 'lobby') {
            sendError(ws, 'Start a game from the lobby');
            break;
          }

          if (game.host !== message.playerId) {
            sendError(ws, 'Only the host can start the game');
            break;
          }

          if (game.players.length < 2) {
            sendError(ws, 'Need at least 2 players');
            break;
          }

          startRound(game, newDeck);
          break;
        }

        case 'HIDE_CARDS': {
          if (game?.state !== 'memorizing' || message.round !== game.round) {
            sendError(ws, 'The opening peek is over');
            break;
          }
          getPlayer(game, message.playerId).memorized = true;
          updateRoster(game, newDeck, 'GAME_UPDATED');
          break;
        }

        case 'PLAY_AGAIN': {
          if (game?.state !== 'finished') {
            sendError(ws, 'Finish the current round first');
            break;
          }
          getPlayer(game, message.playerId).readyForRematch = true;
          updateRoster(game, newDeck, 'GAME_UPDATED');
          break;
        }

        case 'DRAW_CARD': {
          if (!assertCurrentPlayerTurn(ws, game, message.playerId)) break;

          if (game.pendingAction) {
            sendError(ws, 'Resolve the pending action first');
            break;
          }

          if (game.drawnCard) {
            sendError(ws, 'Already drew a card this turn');
            break;
          }

          const card = drawFromDeck(game);
          if (!card) {
            sendError(ws, 'No cards left to draw');
            break;
          }

          game.drawnCard = card;
          broadcastGame(message.gameCode, 'CARD_DRAWN', game, (viewerId) => ({
            playerId: message.playerId,
            ...(viewerId === message.playerId ? { drawnCard: card } : {})
          }));
          break;
        }

        case 'REPLACE_CARD': {
          if (!assertCurrentPlayerTurn(ws, game, message.playerId)) break;

          if (game.pendingAction || !game.drawnCard) {
            sendError(ws, 'Draw a card before replacing one');
            break;
          }

          const player = getPlayer(game, message.playerId);
          if (!player || !isValidCardIndex(player, message.cardIndex)) {
            sendError(ws, 'Invalid card selection');
            break;
          }

          const oldCard = player.cards[message.cardIndex];
          player.cards[message.cardIndex] = game.drawnCard;
          game.discardPile.push(oldCard);
          completeTurn(game, message.playerId);
          broadcastGame(message.gameCode, 'CARD_REPLACED', game, {
            playerId: message.playerId,
            cardIndex: message.cardIndex
          });
          break;
        }

        case 'DISCARD_DRAWN': {
          if (!assertCurrentPlayerTurn(ws, game, message.playerId)) break;

          if (game.pendingAction || !game.drawnCard) {
            sendError(ws, 'Draw a card before discarding one');
            break;
          }

          const discardedCard = game.drawnCard;
          const actionType = getActionType(discardedCard);
          game.discardPile.push(discardedCard);
          game.drawnCard = null;

          if (!actionType) {
            completeTurn(game, message.playerId);
            broadcastGame(message.gameCode, 'CARD_DISCARDED', game);
            break;
          }

          game.pendingAction = {
            playerId: message.playerId,
            type: actionType,
            card: discardedCard,
            selection: null
          };
          broadcastGame(message.gameCode, 'ACTION_PENDING', game);
          break;
        }

        case 'SKIP_ACTION': {
          if (!game?.pendingAction || game.pendingAction.playerId !== message.playerId) {
            sendError(ws, 'No action is waiting on you');
            break;
          }

          completeTurn(game, message.playerId);
          broadcastGame(message.gameCode, 'ACTION_COMPLETED', game);
          break;
        }

        case 'CALL_CABO': {
          if (!assertCurrentPlayerTurn(ws, game, message.playerId)) break;

          if (game.drawnCard || game.pendingAction) {
            sendError(ws, 'Call Cabo before drawing');
            break;
          }

          if (game.caboCallerId) {
            sendError(ws, 'Cabo already called');
            break;
          }

          game.caboCallerId = message.playerId;
          // Keep the original order even if the caller or another player disconnects.
          game.finalTurns = game.players.slice(game.currentTurn + 1)
            .concat(game.players.slice(0, game.currentTurn))
            .map((player) => player.id);
          broadcastGame(message.gameCode, 'CABO_CALLED', game, {
            callerName: getPlayer(game, message.playerId)?.name || 'A player'
          });
          break;
        }

        case 'PEEK_OWN_CARD': {
          if (!assertPendingAction(ws, game, message.playerId, 'peekOwn')) break;

          const player = getPlayer(game, message.playerId);
          if (!player || !isValidCardIndex(player, message.cardIndex)) {
            sendError(ws, 'Invalid card selection');
            break;
          }

          const card = player.cards[message.cardIndex];
          completeTurn(game, message.playerId);
          send(ws, {
            type: 'CARD_PEEKED',
            game: serializeGameForPlayer(game, message.playerId),
            card,
            cardIndex: message.cardIndex
          });
          broadcastGame(message.gameCode, 'GAME_UPDATED', game, {}, ws);
          break;
        }

        case 'PEEK_OPPONENT_CARD': {
          if (!assertPendingAction(ws, game, message.playerId, 'peekOpponent')) break;

          const opponent = getPlayer(game, message.opponentId);
          if (!opponent || opponent.id === message.playerId || !isValidCardIndex(opponent, message.cardIndex)) {
            sendError(ws, 'Invalid opponent card selection');
            break;
          }

          if (isProtectedTarget(game, message.playerId, message.opponentId)) {
            sendError(ws, 'That player called Cabo, so their cards are protected');
            break;
          }

          const card = opponent.cards[message.cardIndex];
          completeTurn(game, message.playerId);
          send(ws, {
            type: 'OPPONENT_CARD_PEEKED',
            game: serializeGameForPlayer(game, message.playerId),
            card,
            cardIndex: message.cardIndex,
            opponentId: message.opponentId
          });
          broadcastGame(message.gameCode, 'GAME_UPDATED', game, {}, ws);
          break;
        }

        case 'SWITCH_CARDS': {
          if (!assertPendingAction(ws, game, message.playerId, 'blindSwitch')) break;

          const player = getPlayer(game, message.playerId);
          const opponent = getPlayer(game, message.opponentId);
          if (
            !player ||
            !opponent ||
            player === opponent ||
            !isValidCardIndex(player, message.playerCardIndex) ||
            !isValidCardIndex(opponent, message.opponentCardIndex)
          ) {
            sendError(ws, 'Invalid card selection');
            break;
          }

          if (isProtectedTarget(game, message.playerId, message.opponentId)) {
            sendError(ws, 'That player called Cabo, so their cards are protected');
            break;
          }

          switchCards(player, opponent, message);
          completeTurn(game, message.playerId);
          broadcastGame(message.gameCode, 'CARDS_SWITCHED', game);
          break;
        }

        case 'GUIDED_PEEK': {
          if (!assertPendingAction(ws, game, message.playerId, 'guidedSwitch')) break;
          if (game.pendingAction.selection) {
            sendError(ws, 'Decide whether to switch the inspected cards');
            break;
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
            sendError(ws, 'Invalid card selection');
            break;
          }

          if (isProtectedTarget(game, message.playerId, message.opponentId)) {
            sendError(ws, 'That player called Cabo, so their cards are protected');
            break;
          }

          game.pendingAction.selection = {
            playerCard: player.cards[message.playerCardIndex],
            opponentCard: opponent.cards[message.opponentCardIndex],
            playerCardIndex: message.playerCardIndex,
            opponentId: message.opponentId,
            opponentCardIndex: message.opponentCardIndex
          };

          send(ws, {
            type: 'GUIDED_CARDS_PEEKED',
            game: serializeGameForPlayer(game, message.playerId),
            ...game.pendingAction.selection
          });
          break;
        }

        case 'COMPLETE_GUIDED_SWITCH': {
          if (!assertPendingAction(ws, game, message.playerId, 'guidedSwitch')) break;

          const selection = game.pendingAction.selection;
          if (!selection) {
            sendError(ws, 'Choose cards to inspect before completing the guided switch');
            break;
          }

          const player = getPlayer(game, message.playerId);
          const opponent = getPlayer(game, selection.opponentId);
          if (
            !player ||
            !opponent ||
            !isValidCardIndex(player, selection.playerCardIndex) ||
            !isValidCardIndex(opponent, selection.opponentCardIndex)
          ) {
            sendError(ws, 'Selected cards are no longer available');
            break;
          }

          if (isProtectedTarget(game, message.playerId, selection.opponentId)) {
            sendError(ws, 'That player called Cabo, so their cards are protected');
            break;
          }

          if (message.shouldSwitch) {
            switchCards(player, opponent, selection);
          }

          completeTurn(game, message.playerId);
          broadcastGame(message.gameCode, message.shouldSwitch ? 'CARDS_SWITCHED' : 'ACTION_COMPLETED', game);
          break;
        }

        case 'MATCH_DISCARD': {
          if (!game || game.state !== 'playing') {
            sendError(ws, 'Game is not currently playing');
            break;
          }

          const actor = getPlayer(game, message.playerId);
          const target = getPlayer(game, message.targetPlayerId);
          const topDiscard = game.discardPile[game.discardPile.length - 1];
          if (!actor || !target || !topDiscard) {
            sendError(ws, 'Cannot match the discard pile right now');
            break;
          }

          if (!isValidCardIndex(target, message.targetCardIndex)) {
            sendError(ws, 'Invalid target card');
            break;
          }

          if (isProtectedTarget(game, message.playerId, message.targetPlayerId)) {
            sendError(ws, 'That player called Cabo, so their cards are protected');
            break;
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
              sendError(ws, 'Choose one of your cards to give them');
              break;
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
          broadcastGame(message.gameCode, 'MATCH_DISCARD_RESULT', game, {
            playerId: message.playerId,
            targetPlayerId: message.targetPlayerId,
            success,
            message: resultMessage
          });
          break;
        }

        case 'LEAVE_GAME': {
          removeClientFromGame(ws, newDeck);
          send(ws, { type: 'GAME_LEFT' });
          break;
        }

        default:
          sendError(ws, 'Unknown message type');
      }
    } catch (error) {
      console.error('Error handling message:', error);
      sendError(ws, 'Invalid message');
    }
  });

  ws.on('close', () => removeClientFromGame(ws, newDeck));
}

function createServer({ port = 8080, newDeck = createDeck } = {}) {
  const server = new WebSocket.Server({ port });
  server.on('connection', (ws) => handleConnection(ws, newDeck));
  return server;
}

if (require.main === module) {
  createServer().on('listening', () => console.log('Cabo WebSocket server running on ws://localhost:8080'));
}

module.exports = { createServer };
