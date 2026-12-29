import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Logo, TableArt } from './DeckArt';

interface Card {
  suit: '♠' | '♥' | '♦' | '♣';
  value: 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';
}

interface Player {
  id: string;
  name: string;
  isHost: boolean;
  cards: Array<Card | null>;
  score: number;
  memorized?: boolean;
  readyForRematch: boolean;
}

type PendingActionType = 'peekOwn' | 'peekOpponent' | 'blindSwitch' | 'guidedSwitch';

interface PendingAction {
  playerId: string;
  type: PendingActionType;
  card: Card;
  selection: GuidedPeek | null;
}

interface Game {
  code: string;
  host: string;
  players: Player[];
  results: Array<{ id: string; name: string; cards: Card[]; score: number; rank: number }>;
  state: 'lobby' | 'memorizing' | 'playing' | 'finished';
  currentTurn: number;
  turnId: string | null;
  deck: Array<Card | null>;
  discardPile: Card[];
  matchId: string;
  matchRace: { entered: boolean; remainingMs: number } | null;
  handoff: { winnerId: string; recipients: string[] } | null;
  round: number;
  drawnCard: Card | null;
  currentPlayerId: string | null;
  caboCallerId: string | null;
  caboTurnsRemaining: number;
  pendingAction: PendingAction | null;
}

interface GuidedPeek {
  playerCard: Card;
  opponentCard: Card;
  playerCardIndex: number;
  opponentId: string;
  opponentCardIndex: number;
}

type MessageType =
  | 'CREATE_GAME'
  | 'JOIN_GAME'
  | 'START_GAME'
  | 'HIDE_CARDS'
  | 'PLAY_AGAIN'
  | 'DRAW_CARD'
  | 'REPLACE_CARD'
  | 'DISCARD_DRAWN'
  | 'CALL_CABO'
  | 'PEEK_OWN_CARD'
  | 'PEEK_OPPONENT_CARD'
  | 'SWITCH_CARDS'
  | 'GUIDED_PEEK'
  | 'COMPLETE_GUIDED_SWITCH'
  | 'SKIP_ACTION'
  | 'MATCH_DISCARD'
  | 'GIVE_MATCH_CARD'
  | 'LEAVE_GAME'
  | 'GAME_CREATED'
  | 'GAME_JOINED'
  | 'GAME_STARTED'
  | 'GAME_UPDATED'
  | 'CARD_DRAWN'
  | 'CARD_REPLACED'
  | 'CARD_DISCARDED'
  | 'ACTION_PENDING'
  | 'ACTION_COMPLETED'
  | 'CABO_CALLED'
  | 'CARD_PEEKED'
  | 'OPPONENT_CARD_PEEKED'
  | 'GUIDED_CARDS_PEEKED'
  | 'CARDS_SWITCHED'
  | 'MATCH_DISCARD_RESULT'
  | 'MATCH_PENDING'
  | 'MATCH_CARD_GIVEN'
  | 'GAME_LEFT'
  | 'PLAYER_LEFT'
  | 'ERROR';

interface ServerMessage {
  type: MessageType;
  game?: Game;
  token?: string;
  message?: string;
  card?: Card;
  callerName?: string;
}

const WS_URL = process.env.NODE_ENV === 'development'
  ? 'ws://localhost:8080'
  : `wss://${window.location.host}/api/ws`;

const SEAT_KEY = 'cabo.seat';
interface Seat { playerId: string; gameCode: string; token: string }

function savedSeat(): Seat | null {
  try {
    const seat = JSON.parse(sessionStorage.getItem(SEAT_KEY) || 'null');
    const invite = new URLSearchParams(window.location.search).get('room');
    if (typeof seat?.playerId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(seat.playerId) ||
        typeof seat.gameCode !== 'string' || !/^[0-9A-Z]{6}$/.test(seat.gameCode) ||
        typeof seat.token !== 'string' || !seat.token || seat.token.length > 128 ||
        (invite !== null && invite.toUpperCase() !== seat.gameCode)) return null;
    return { playerId: seat.playerId, gameCode: seat.gameCode, token: seat.token };
  } catch {
    return null;
  }
}

function rememberSeat(seat: Seat | null) {
  try {
    if (seat) sessionStorage.setItem(SEAT_KEY, JSON.stringify(seat));
    else sessionStorage.removeItem(SEAT_KEY);
  } catch {
    // Browsers that block storage can still reconnect using the in-memory seat.
  }
}

const getCardDisplay = (card: Card): string => `${card.value}${card.suit}`;

const getCardValue = (card: Card): number => {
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
};

const isRedCard = (card: Card): boolean => card.suit === '♥' || card.suit === '♦';

const getActionType = (card: Card | null): PendingActionType | null => {
  if (!card) return null;
  if (card.value === '7' || card.value === '8') return 'peekOwn';
  if (card.value === '9' || card.value === '10') return 'peekOpponent';
  if (card.value === 'J' || card.value === 'Q') return 'blindSwitch';
  if (card.value === 'K' && !isRedCard(card)) return 'guidedSwitch';
  return null;
};

type Send = (type: MessageType, payload?: Record<string, unknown>) => void;
type ScreenProps = { game: Game; me: Player; send: Send };
type Popup = 'rules' | 'leave' | 'cabo' | null;

const paths = {
  book: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  group: 'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6M17 5a3 3 0 0 1 0 6m2 4q3 1 3 5',
  sound: 'M3 9h4l5-5v16l-5-5H3ZM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  muted: 'M3 9h4l5-5v16l-5-5H3ZM16 9l6 6m0-6-6 6',
  dice: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM7.5 7.5h.1m8.9 0h.1m-4.6 4.5h.1m-4.6 4.5h.1m8.9 0h.1',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  join: 'M15 3h4q2 0 2 2v14q0 2-2 2h-4M2 12h13M9 6l6 6-6 6',
  leave: 'M9 3H5Q3 3 3 5v14q0 2 2 2h4m0-9h13m-6-6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  copy: 'M9 9h12v12H9ZM5 15H3V3h12v2',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  check: 'm4 12 5 5L20 6',
  lock: 'M5 11h14v10H5ZM8 11V7a4 4 0 1 1 8 0v4m-4 4v2',
  cards: 'M10 6h11v15H10ZM7 18H4L2 4l11-2 .3 2',
};
function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={name === 'dice' ? 2.3 : 1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]}/>
  </svg>;
}

const aliases = ['Lucky Fox', 'Red Jack', 'Clever Cat', 'Wild Ace', 'King Kiwi', 'Blue Jay', 'Jolly Joker', 'Queen Bee', 'Card Shark', 'Sneaky Pete'];

function clearInvite() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('room')) return;
  url.searchParams.delete('room');
  window.history.replaceState(window.history.state, '', url);
}

function Menu({ send, connected, error, clearError }: {
  send: Send; connected: boolean; error: string; clearError: () => void;
}) {
  const [invite, setInvite] = useState(() => {
    const room = new URLSearchParams(window.location.search).get('room');
    if (room === null) return null;
    return /^[a-z0-9]{6}$/i.test(room) ? room.toUpperCase() : '';
  });
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [joining, setJoining] = useState(invite !== null);
  const [hint, setHint] = useState(invite === '' ? 'Invalid room link. Enter the room code instead.' : '');
  const nameField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);

  function changeMode(join: boolean) {
    clearInvite();
    setInvite(null);
    setJoining(join);
    setHint('');
    clearError();
    if (join && name.trim()) requestAnimationFrame(() => codeField.current?.focus());
    else nameField.current?.focus();
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setHint('Choose a name or roll the dice for one.');
      nameField.current?.focus();
    } else if (joining && !invite && code.length !== 6) {
      setHint('Enter the six-character room code.');
      codeField.current?.focus();
    } else if (connected) {
      clearError();
      send(joining ? 'JOIN_GAME' : 'CREATE_GAME', { playerName: name.trim(), gameCode: joining ? invite || code : undefined });
    }
  }
  function rollName() {
    const options = aliases.filter((alias) => alias !== name);
    setName(options[Math.floor(Math.random() * options.length)]);
    setHint('');
    clearError();
  }
  return <main className="home">
    <TableArt/>
    <section className="welcome">
      <h1><Logo/></h1>
      <p className="tagline">{invite ? <>You’re invited to room <strong className="invite-code">{invite}</strong></> :
        'Remember your cards. Lowest score wins.'}</p>
      <form className="entry" onSubmit={submit} onChange={() => {setHint(''); clearError();}}>
        <label htmlFor="player">Your name</label>
        <div className="field">
          <Icon name="user" size={21}/>
          <input ref={nameField} id="player" value={name} onChange={e => setName(e.target.value)}
            placeholder="Enter a nickname" autoComplete="off" maxLength={20}/>
          <button className="roll" type="button" onClick={rollName} title="Random nickname" aria-label="Random nickname">
            <Icon name="dice" size={24}/>
          </button>
        </div>
        {joining && !invite && <div className="join-field">
          <label htmlFor="code">Room code</label>
          <div className="field">
            <Icon name="cards"/>
            <input ref={codeField} id="code" value={code} autoComplete="off" autoCapitalize="characters"
              onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6))}
              placeholder="6-character code"/>
          </div>
        </div>}
        {(hint || error) && <p className="error" role="alert">{hint || error}</p>}
        <button type="submit" className="btn primary" disabled={!connected}>
          {joining ? 'Join room' : 'Create room'} <Icon name="arrow" size={22}/>
        </button>
        <button className={joining ? 'link' : 'btn secondary'} type="button" onClick={() => changeMode(!joining)}>
          <Icon name={joining ? 'back' : 'join'}/>{invite ? 'Back to menu' : joining ? 'Back to create room' : 'Join with code'}
        </button>
      </form>
      <div className="meta"><Icon name="group" size={18}/>2–8 players<span/><Icon name="cards" size={17}/>52 cards</div>
    </section>
  </main>;
}

function useCopy(keepManual = false) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  useEffect(() => {
    if (status === 'idle' || (keepManual && status === 'manual')) return;
    const timeout = window.setTimeout(() => setStatus('idle'), 2400);
    return () => window.clearTimeout(timeout);
  }, [status, keepManual]);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      setStatus('manual');
    }
  }
  return { status, copy };
}

function RoomCode({ code, large = false }: { code: string; large?: boolean }) {
  const { status, copy } = useCopy();
  return <div className={`room-code ${large ? 'large' : ''}`}>
    <span className="eyebrow">Room code</span>
    <button onClick={() => copy(code)} aria-label={`Copy room code ${code}`} title="Copy room code">
      <strong>{code}</strong><Icon name={status === 'copied' ? 'check' : 'copy'} size={large ? 24 : 16}/>
    </button>
    {status !== 'idle' && <span role="status">{status === 'copied' ? 'Copied!' : 'Select the code to copy'}</span>}
  </div>;
}

function RoomInvite({ code }: { code: string }) {
  const { status, copy } = useCopy(true);
  const link = new URL(`/?room=${code}`, window.location.origin).href;
  return <div className="room-invite">
    <RoomCode code={code} large/>
    <button className="btn secondary" onClick={() => copy(link)} aria-live="polite">
      <Icon name={status === 'copied' ? 'check' : 'link'}/>
      {status === 'copied' ? 'Link copied!' : 'Copy room link'}
    </button>
    {status === 'manual' && <label className="manual-link">
      Select and copy this room link:
      <input readOnly value={link} onFocus={event => event.currentTarget.select()}/>
    </label>}
  </div>;
}

function Avatar({ index }: { index: number }) {
  return <span className={`avatar color-${index}`} aria-hidden="true">
    <img src="/mark.svg" alt=""/>
  </span>;
}

function Lobby({ game, me, send }: ScreenProps) {
  const host = game.host === me.id;
  const count = game.players.length;
  return <main className="waiting">
    <TableArt/>
    <section className="room">
      <h1>Game lobby</h1>
      <p>Invite friends with a link or share the room code.</p>
      <RoomInvite code={game.code}/>
      <div className="roster-heading"><strong>Players</strong><span>{count} / 8</span></div>
      <ul className="roster">
        {game.players.map((player,i) => <li key={player.id}>
          <Avatar index={i}/><strong className="truncate">{player.name}</strong>
          {player.id === me.id && <small>You</small>}{player.isHost && <b>Host</b>}
        </li>)}
        {count < 8 && <li className="empty-seat"><span/>Waiting for players</li>}
      </ul>
      {host ? <button className="btn primary" disabled={count < 2} onClick={() => send('START_GAME')}>
        {count < 2 ? 'Waiting for one more player' : 'Start game'}<Icon name="arrow"/>
      </button> : <p className="wait-note" role="status">Waiting for the host to start</p>}
    </section>
  </main>;
}

function Rules() {
  return <div className="rules">
    <h2 id="popup-title">How to play</h2>
    <p>Finish with the lowest total. Tied players share the win.</p>
    <h3>On your turn</h3>
    <p>Memorize your top two cards once, then hide them. Play starts when everyone is ready. Cards in your hand stay face down, even after a swap.</p>
    <p>Draw from the deck, then swap your draw for one of your cards or discard it for its action. You can’t do both. Peeks are private and temporary.</p>
    <dl>
      <dt>7, 8</dt><dd>Peek at one of your cards.</dd>
      <dt>9, 10</dt><dd>Peek at an opponent’s card.</dd>
      <dt>J, Q</dt><dd>Swap with an opponent without looking.</dd>
      <dt>K ♠ ♣</dt><dd>Look at both cards, then decide whether to swap.</dd>
    </dl>
    <h3>Match at any time</h3>
    <p>Choose Match, then tap your card or an opponent’s card to play it immediately. Match the public discard by rank, not suit or color. A wrong guess costs you an extra hidden card.</p>
    <h3>First to the pile</h3>
    <p>The first correct tap to reach the server wins. Other correct taps within half a second lose the race. Only the winning card goes on the pile.</p>
    <p>If you played someone else’s card, give them a card first. Then give one card to each runner-up, in order, without giving anyone two. You choose the cards. If you run out, you’re done. The new discard is open for matching again.</p>
    <h3>Calling Cabo</h3>
    <p>Call before you draw. Your hand is protected. Finish your turn, then everyone else gets one last turn before the reveal.</p>
    <h3>Scoring</h3>
    <p>A = 1. Numbers score face value. J = 11, Q = 12, black K = 13, <strong className="red">red K = −1</strong>.</p>
  </div>;
}

interface Pick { playerId: string; index: number }

function CardFace({ card }: { card: Card | null }) {
  if (!card) return <span className="playing-card back" aria-hidden="true"/>;
  return <span className={`playing-card face ${isRedCard(card) ? 'red' : ''}`} aria-hidden="true">
    <span>{card.value}</span><b>{card.suit}</b><span>{card.value}</span>
  </span>;
}

function OpeningPeek({ game, me, send }: ScreenProps) {
  const ready = game.players.filter(player => player.memorized).length;
  return <main className="waiting">
    <TableArt/>
    <section className="room opening">
      <span className="eyebrow">Round {game.round} · Private peek</span>
      <h1>{me.memorized ? 'Cards hidden' : 'Memorize your cards'}</h1>
      <p>{me.memorized ? 'Waiting for everyone to hide their cards.' :
        'Remember the top two and where they are. You only get one look.'}</p>
      <div className="hand-grid">
        {me.cards.map((card, i) => <div key={i} role="img"
          aria-label={`${i < 2 ? 'Top' : 'Bottom'} ${i % 2 ? 'right' : 'left'}: ${card ? getCardDisplay(card) : 'face down'}`}>
          <CardFace card={card}/>
        </div>)}
      </div>
      {!me.memorized && <button className="btn primary" onClick={() => send('HIDE_CARDS', { round: game.round })}>
        <Icon name="lock"/>Hide my cards
      </button>}
      <p role="status">{ready} of {game.players.length} ready</p>
    </section>
  </main>;
}

const actionNames: Record<PendingActionType, string> = {
  peekOwn: 'Peek at your card', peekOpponent: 'Peek at a rival’s card',
  blindSwitch: 'Blind swap', guidedSwitch: 'Guided swap'
};

function GameTable({ game, me, send, onCall, connected }: ScreenProps & { onCall: () => void; connected: boolean }) {
  const [matchingId, setMatchingId] = useState<string | null>(null);
  const [requestedTurn, setRequestedTurn] = useState<string | null>(null);
  const [drawFailed, setDrawFailed] = useState(false);
  const pile = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState<number | null>(null);
  const [other, setOther] = useState<Pick | null>(null);
  const active = game.players.find(p => p.id === game.currentPlayerId)!;
  const myTurn = active.id === me.id;
  const caller = game.players.find(p => p.id === game.caboCallerId);
  const top = game.discardPile[game.discardPile.length - 1];
  const draw = game.drawnCard;
  const power = getActionType(draw);
  const pending = game.pendingAction;
  const action = myTurn ? pending?.type : undefined;
  const guided = pending?.selection;
  const opponents = game.players.filter(p => p.id !== me.id);
  const race = game.matchRace;
  const handoff = game.handoff;
  const winner = game.players.find(p => p.id === handoff?.winnerId);
  const recipient = game.players.find(p => p.id === handoff?.recipients[0]);
  const giving = winner?.id === me.id;
  const matching = matchingId === game.matchId && !race?.entered && !handoff;
  const paused = !!race || !!handoff;
  const canTarget = (p: Player) => p.id !== game.caboCallerId && p.cards.length > 0;
  const readyToDraw = myTurn && !draw && !pending;
  const drawing = readyToDraw && !!requestedTurn && requestedTurn === game.turnId;
  const canDraw = readyToDraw && !drawing && !matching && !paused;
  const swap = action === 'blindSwitch' || action === 'guidedSwitch';
  const needOwn = matching || !!draw || action === 'peekOwn' || swap;
  const needOther = matching || action === 'peekOpponent' || swap;
  const hasTarget = opponents.some(canTarget);
  const target = opponents.find(p => p.id === other?.playerId);
  const signature = game.players.map(p => p.id + ':' + p.cards.length).join('|');

  function resetSelection() {
    setOwn(null);
    setOther(null);
    setMatchingId(null);
  }
  // A changed hand can move the chosen slot, even in the middle of another turn.
  useEffect(() => {
    setOwn(null);
    setOther(null);
  }, [signature, game.matchId, game.caboCallerId, action, guided?.opponentId, paused]);
  useEffect(() => setMatchingId(null), [game.matchId, game.caboCallerId]);
  useEffect(() => {
    if (!readyToDraw || requestedTurn !== game.turnId) {
      setRequestedTurn(null);
      setDrawFailed(false);
    }
  }, [game.turnId, readyToDraw, requestedTurn]);

  // A resume snapshot can already contain the draw. Only retry after
  // recovery, on the original turn, with no card or race in progress.
  useEffect(() => {
    if (!drawing || !connected || paused || drawFailed) return;
    let attempts = 0;
    let timer: number;
    function submit() {
      send('DRAW_CARD', { turnId: requestedTurn });
      attempts++;
      timer = window.setTimeout(attempts < 3 ? submit : () => setDrawFailed(true), 1500 * attempts);
    }
    submit();
    return () => window.clearTimeout(timer);
  }, [drawing, requestedTurn, connected, paused, drawFailed, send]);

  function requestDraw() {
    setDrawFailed(false);
    // Rooms opened before the turn-ID rollout support a single send only.
    if (!game.turnId) send('DRAW_CARD');
    else setRequestedTurn(game.turnId);
  }
  function execute(type: MessageType, payload?: Record<string, unknown>) {
    resetSelection();
    send(type, payload);
  }
  function select(player: Player, index: number, button: HTMLButtonElement) {
    if (matching) {
      execute('MATCH_DISCARD', {
        matchId: game.matchId, targetPlayerId: player.id, targetCardIndex: index
      });
      const end = pile.current?.querySelector('.face')?.getBoundingClientRect();
      if (end && button.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const start = button.getBoundingClientRect();
        const dx = end.left - start.left + (end.width - start.width) / 2;
        const dy = end.top - start.top + (end.height - start.height) / 2;
        button.animate([
          { transform: 'none', zIndex: 2 },
          { transform: `translate(${dx}px,${dy}px) rotate(-8deg)`, opacity: 0.25, zIndex: 2 }
        ], { duration: 300, easing: 'ease-out' });
      }
      return;
    }
    if (player.id === me.id) {
      setOwn(own === index ? null : index);
    } else {
      setOther(other?.playerId === player.id && other.index === index ? null : { playerId: player.id, index });
    }
  }
  function hand(player: Player) {
    const mine = player.id === me.id;
    const protectedHand = !mine && player.id === game.caboCallerId;
    const enabled = handoff ? giving && mine :
      (matching || (!paused && !guided)) && (mine ? needOwn : needOther && !protectedHand);
    const highlighted = handoff ? recipient?.id === player.id : active.id === player.id;
    return <div key={player.id} className={`hand ${mine ? 'mine' : ''} ${highlighted ? 'active' : ''}`}>
      <div className="hand-name">
        <Avatar index={game.players.indexOf(player)}/>
        <strong className="truncate" title={player.name}>{mine ? 'You' : player.name}</strong>
        {player.id === game.caboCallerId && <span aria-label="Protected" title="Protected"><Icon name="lock" size={15}/></span>}
      </div>
      {player.cards.length === 0 ? <small>No cards</small> : <div className="hand-grid">
        {player.cards.map((card,i) => {
          const selected = mine ? own === i : other?.playerId === player.id && other?.index === i;
          const label = `${mine ? 'Your' : player.name + '’s'} card ${i+1}, ${card ? getCardDisplay(card) : 'face down'}`;
          return <button key={i} aria-label={label} aria-pressed={selected}
            disabled={!enabled} onClick={event => select(player,i,event.currentTarget)}>
            <CardFace card={card}/>
            {selected && <span className="selection-mark"><Icon name="check" size={15}/></span>}
          </button>;
        })}
      </div>}
    </div>;
  }
  function describeCard(player: Player, index: number) {
    const owner = player.id === me.id ? 'your' : `${player.name}’s`;
    const card = player.cards[index];
    if (card) return `${owner} ${getCardDisplay(card)}`;
    const position = ['top left', 'top right', 'bottom left', 'bottom right'][index];
    return player.cards.length <= 4 ? `${owner} ${position} card` : `${owner} card ${index + 1}`;
  }
  const selfLabel = own === null ? '' : describeCard(me, own);
  const otherLabel = other && target ? describeCard(target, other.index) : '';
  const pairReady = own !== null && other && target && canTarget(target);
  function controls() {
    if (handoff && winner && recipient) {
      if (!giving) return <>
        <h2>{winner.name} won the match</h2>
        <p>Waiting for {winner.name} to give {recipient.id === me.id ? 'you' : recipient.name} a card.</p>
      </>;
      return <>
        <h2>Give {recipient.name} a card</h2>
        <p>{own === null ? 'You won the match. Choose one of your face-down cards.' : `Give ${selfLabel} to ${recipient.name}?`}</p>
        <button className="btn primary" disabled={own === null} onClick={() => execute('GIVE_MATCH_CARD', {
          matchId: game.matchId, recipientId: recipient.id, cardIndex: own
        })}>Give card <Icon name="arrow" size={18}/></button>
        {handoff.recipients.length > 1 && me.cards.length > 1 &&
          <small>Next: {game.players.find(p => p.id === handoff.recipients[1])?.name}</small>}
      </>;
    }
    if (matching) return <>
      <h2>Match {top.value}</h2>
      <p>Tap your card or an opponent’s card to play it immediately.</p>
      <small>Wrong guess? You take one extra card.</small>
      <button className="link" onClick={resetSelection}>Cancel</button>
    </>;
    if (race) return <>
      <h2>{race.entered ? 'Checking the pile…' : 'Race to the pile!'}</h2>
      <p>{race.entered ? 'The first correct match wins.' : `Match a ${top.value} before the race closes.`}</p>
    </>;
    if (!myTurn) return <>
      <h2>{active.name}’s turn</h2>
      <p>{pending ? `${active.name} is using a ${getCardDisplay(pending.card)}.` : 'Watch the discard pile. You can match even when it’s not your turn.'}</p>
    </>;
    if (draw) return <>
      <h2>You drew {getCardDisplay(draw)}</h2>
      <p>{own !== null ? `Replace ${selfLabel} with ${getCardDisplay(draw)}?` : me.cards.length ?
        'Select a card in your hand to replace it, or discard your draw.' : 'No cards in hand. Discard your draw to continue.'}</p>
      <div className="row">
        {me.cards.length > 0 && <button className="btn primary" disabled={own === null}
          onClick={() => execute('REPLACE_CARD',{ cardIndex:own })}>Swap in</button>}
        <button className="btn secondary" onClick={() => execute('DISCARD_DRAWN')}>
          {power ? 'Use action' : 'Discard'}
        </button>
      </div>
      {power && <small>Discard to use: {actionNames[power].toLowerCase()}</small>}
    </>;
    if (action && pending) {
      if (guided) return <>
        <h2>Switch these cards?</h2>
        <p>You: {getCardDisplay(guided.playerCard)} · {opponents.find(p => p.id === guided.opponentId)?.name}: {getCardDisplay(guided.opponentCard)}</p>
        <div className="row">
          <button className="btn primary" onClick={() => execute('COMPLETE_GUIDED_SWITCH',{ shouldSwitch:true })}>Switch cards</button>
          <button className="btn secondary" onClick={() => execute('COMPLETE_GUIDED_SWITCH',{ shouldSwitch:false })}>Keep cards</button>
        </div>
      </>;
      const possible = (!needOwn || !!me.cards.length) && (!needOther || hasTarget);
      const ready = swap ? pairReady : action === 'peekOwn' ? own !== null : other;
      const commit = () => {
        if (swap && other) execute(action === 'blindSwitch' ? 'SWITCH_CARDS' : 'GUIDED_PEEK',{
          opponentId:other.playerId, playerCardIndex:own, opponentCardIndex:other.index
        });
        else if (action === 'peekOwn') execute('PEEK_OWN_CARD',{ cardIndex:own });
        else if (other) execute('PEEK_OPPONENT_CARD',{ opponentId:other.playerId, cardIndex:other.index });
      };
      return <>
        <h2>{actionNames[action]}</h2>
        <p>{!possible ? 'No eligible cards. Skip this action to finish your turn.' :
          ready ? swap ? `Selected ${selfLabel} and ${otherLabel}.` : `Selected ${selfLabel || otherLabel}.` :
          swap ? 'Choose one of your cards and one opponent’s card.' :
          action === 'peekOwn' ? 'Choose a card from your hand.' : 'Choose a card from another hand.'}</p>
        <div className="row">
          {possible && <button className="btn primary" disabled={!ready} onClick={commit}>
            {swap ? action === 'guidedSwitch' ? 'Look at both' : 'Swap blind' : 'Reveal card'}
          </button>}
          <button className="link" onClick={() => execute('SKIP_ACTION')}>Skip action</button>
        </div>
      </>;
    }
    return <>
      <h2>Your turn</h2>
      <p>{drawing ? drawFailed ? 'No response from the table. Retry to check your draw.' :
        connected ? 'Waiting for your card…' : 'Your draw will resume when you reconnect.' :
        game.caboCallerId ? 'Draw a card to play your last turn.' : 'Draw from the deck, or call Cabo before drawing.'}</p>
      <div className="row">
        <button className="btn primary" disabled={drawing && !drawFailed} onClick={requestDraw}>
          {drawing ? drawFailed ? 'Retry draw' : 'Drawing…' : 'Draw card'} <Icon name="arrow" size={18}/>
        </button>
        {!game.caboCallerId && <button className="btn secondary" disabled={drawing} onClick={onCall}>Call Cabo</button>}
      </div>
    </>;
  }
  return <main className="game-board">
    <div className="board-info">
      <strong>Round {game.round}</strong>
      {game.caboCallerId ? <span><Icon name="lock" size={16}/>{caller ? `${caller.name} called Cabo` : 'Cabo caller left'} · {game.caboTurnsRemaining} left</span> :
        <span><Icon name="group" size={17}/>{game.players.length} players</span>}
    </div>
    <section className="opponents" aria-label="Other players">{opponents.map(hand)}</section>
    <section className="play-area">
      <div className="piles">
        <button className="pile" aria-label={`Draw from deck, ${game.deck.length} left`} disabled={!canDraw}
          onClick={requestDraw}>
          <CardFace card={null}/><small>Deck · {game.deck.length}</small>
        </button>
        <div className="pile" ref={pile}>
          <CardFace card={top}/>
          <small>Discard</small>
          {race && <span className="race-clock" style={{ animationDuration: `${race.remainingMs}ms` }}/>}
        </div>
        {draw && <div className="pile fresh"><CardFace card={draw}/><small>Drawn</small></div>}
      </div>
      <div className="action-area">
        <div className="instruction" aria-live="polite">{controls()}</div>
        {!matching && !handoff && !race?.entered && <button className="match-link" disabled={!me.cards.length || drawing}
          onClick={() => {resetSelection(); setMatchingId(game.matchId);}}>
          <Icon name="cards" size={18}/>Match {getCardDisplay(top)}
        </button>}
      </div>
      {hand(me)}
    </section>
  </main>;
}

function Results({ game, me, send, connected }: ScreenProps & { connected: boolean }) {
  const winners = game.results.filter(p => p.rank === 1);
  const ready = game.players.filter(p => p.readyForRematch);
  const alone = game.players.length === 1;
  const [vote, setVote] = useState<'idle' | 'pending' | 'failed'>('idle');
  const pending = vote === 'pending' && !me.readyForRematch;

  // Only retry this round's vote. A new deal unmounts Results, and a resumed
  // seat returns its current ready flag before connected becomes true.
  useEffect(() => {
    if (!pending || !connected) return;
    let attempts = 0;
    let timer: number;
    function submit() {
      send('PLAY_AGAIN', { round: game.round });
      attempts++;
      timer = window.setTimeout(attempts < 3 ? submit : () => setVote('failed'), 2500 * attempts);
    }
    submit();
    return () => window.clearTimeout(timer);
  }, [pending, connected, game.round, send]);

  return <main className="waiting">
    <TableArt/>
    <section className="room results">
      <span className="eyebrow">Round {game.round} · Final scores</span>
      <h1>{winners.length > 1 ? 'Tie: ' : ''}{winners.map(p => p.name).join(', ')}{winners.length === 1 ? ' wins!' : ''}</h1>
      <ol>
        {game.results.map(p => <li key={p.id} className={p.rank === 1 ? 'winner' : ''}>
          <span>{p.rank}.</span>
          <strong className="truncate" title={p.name}>{p.name}{p.id === me.id && ' (you)'}</strong>
          <div>{p.cards.length ? p.cards.map(card => <span key={getCardDisplay(card)}
            title={`${getCardValue(card)} points`} className={isRedCard(card) ? 'red' : ''}>{getCardDisplay(card)}</span>) : 'No cards'}</div>
          <b>{p.score} pts</b>
        </li>)}
      </ol>
      <p role="status">{alone ? 'Return to the lobby to invite another player.' :
        ready.length ? `Ready: ${ready.map(p => p.name).join(', ')} (${ready.length}/${game.players.length})` :
        'The next deal starts when everyone is ready.'}</p>
      {vote === 'failed' && !me.readyForRematch && <p role="alert">No confirmation from the table. Please try again.</p>}
      <button className="btn primary" disabled={me.readyForRematch || pending} onClick={() => setVote('pending')}>
        {pending ? 'Sending…' : alone ? 'Return to lobby' : me.readyForRematch ? 'Waiting for players' : 'Play again'} <Icon name="arrow"/>
      </button>
      <button className="link" onClick={() => { setVote('idle'); send('LEAVE_GAME'); }}>Back to menu</button>
    </section>
  </main>;
}

function Dialog({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="popup-title" onCancel={onClose}
    onClick={e => {if (e.target === ref.current) onClose();}}>
    <div className="dialog-body">
      <button className="close" onClick={onClose} aria-label="Close"><Icon name="close" size={24}/></button>
      {children}
    </div>
  </dialog>;
}

function CaboCardGame() {
  const [game, setGame] = useState<Game | null>(null);
  const [initialSeat] = useState(savedSeat);
  const [playerId] = useState(() => initialSeat?.playerId ?? `player_${Date.now()}_${Math.random().toString(36).slice(2)}`);
  const [restoring, setRestoring] = useState(!!initialSeat);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [popup, setPopup] = useState<Popup>(null);
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const me = game?.players.find(p => p.id === playerId);

  function turnSound() {
    const ctx = audio.current;
    if (!ctx || ctx.state !== 'running') return;
    const tick = ctx.createOscillator();
    const gain = ctx.createGain();
    tick.frequency.setValueAtTime(750, ctx.currentTime);
    tick.frequency.exponentialRampToValueAtTime(390, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.13);
    tick.connect(gain).connect(ctx.destination);
    tick.start();
    tick.stop(ctx.currentTime + 0.14);
  }
  async function toggleSound() {
    if (sound) {
      await audio.current?.suspend();
      setSound(false);
    } else {
      try {
        audio.current ??= new AudioContext();
        await audio.current.resume();
        setSound(true);
        turnSound();
      } catch {
        setNotice('Sound isn’t available in this browser.');
      }
    }
  }
  useEffect(() => {
    if (game?.currentPlayerId === playerId) turnSound();
  }, [game?.currentPlayerId, playerId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    setPopup(null);
    setNotice('');
    if (game?.state) setError('');
  }, [game?.state]);

  useEffect(() => {
    let retry: number;
    let delay = 500;
    let seat = initialSeat;
    const connect = () => {
      window.clearTimeout(retry);
      const ws = new WebSocket(WS_URL);
      socket.current = ws;
      ws.onopen = () => {
        if (seat) {
          ws.send(JSON.stringify({ type: 'RESUME', ...seat }));
        } else {
          setConnected(true);
        }
      };
      ws.onclose = () => {
        socket.current = null;
        setConnected(false);
        if (!seat) setGame(null);
        retry = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 10000);
      };
      ws.onmessage = (event) => {
        const message: ServerMessage = JSON.parse(event.data);
        if (message.token && message.game) {
          seat = { playerId, gameCode: message.game.code, token: message.token };
          rememberSeat(seat);
          clearInvite();
          setRestoring(false);
          delay = 500;
          setConnected(true);
        }
        if (message.game) setGame(message.game);
        switch (message.type) {
          case 'GAME_LEFT':
            seat = null;
            rememberSeat(null);
            setRestoring(false);
            setError(message.message || '');
            setConnected(true);
            setGame(null);
            break;
          case 'CARD_PEEKED':
          case 'OPPONENT_CARD_PEEKED':
            if (message.card) setNotice(`You peeked at ${getCardDisplay(message.card)}.`);
            break;
          case 'CARDS_SWITCHED':
            setNotice('Cards switched.');
            break;
          case 'MATCH_DISCARD_RESULT':
          case 'MATCH_CARD_GIVEN':
            if (message.message) setNotice(message.message);
            break;
          case 'ERROR':
            if (message.message) setError(message.message);
            break;
        }
      };
    };
    const offline = () => socket.current?.close();
    const online = () => { if (!socket.current) connect(); };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    connect();
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      window.clearTimeout(retry);
      if (socket.current) {
        socket.current.onopen = null;
        socket.current.onclose = null;
        socket.current.onmessage = null;
        socket.current.close();
      }
      audio.current?.close();
    };
  }, [playerId, initialSeat]);

  const gameCode = game?.code;
  const send = useCallback<Send>((type, payload) => {
    if (!connected || socket.current?.readyState !== WebSocket.OPEN) return;
    setError('');
    setNotice('');
    socket.current.send(JSON.stringify({ type, gameCode, ...payload, playerId }));
  }, [connected, gameCode, playerId]);
  const playing = game?.state === 'playing' || game?.state === 'memorizing';
  const close = () => setPopup(null);
  return <div className={`app ${playing ? 'at-table' : ''}`}>
    <header className="topbar">
      {!game ? <div className="brand"><img src="/mark.svg" alt=""/>Cabo</div> :
        <button className="link leave" onClick={() => setPopup('leave')}><Icon name="leave"/> Leave</button>}
      {game && game.state !== 'lobby' && <RoomCode code={game.code}/>}
      <nav aria-label="Game tools">
        <button className="link guide" aria-label="How to play" onClick={() => setPopup('rules')}><Icon name="book"/>How to play</button>
        <button className="sound" title={sound ? 'Mute turn sounds' : 'Enable turn sounds'}
          aria-label="Turn sounds" aria-pressed={sound} onClick={toggleSound}>
          <Icon name={sound ? 'sound' : 'muted'} size={21}/>
        </button>
      </nav>
    </header>
    {restoring && <main className="waiting">
      <TableArt/>
      <section className="room" role="status">
        <h1>Rejoining your table…</h1>
        <p>Restoring your seat in room {initialSeat?.gameCode}.</p>
      </section>
    </main>}
    {!game && !restoring && <Menu send={send} connected={connected} error={error} clearError={() => setError('')}/>}
    {game && me && (game.state === 'lobby' ? <Lobby game={game} me={me} send={send}/> :
      game.state === 'memorizing' ? <OpeningPeek game={game} me={me} send={send}/> :
      playing ? <GameTable game={game} me={me} send={send} connected={connected} onCall={() => setPopup('cabo')}/> :
      <Results key={game.round} game={game} me={me} send={send} connected={connected}/>)}
    {!game && !restoring && <footer>
      <span className={`connection ${connected ? 'online' : ''}`} role="status">
        {connected ? 'Connected' : 'Connecting to server…'}
      </span>
      <div className="suits" aria-hidden="true">♠ <span>♥</span> ♣ <span>♦</span></div>
    </footer>}
    {game && !connected ? <span className="toast" role="status">Reconnecting to your table…</span> :
    (notice || (game && error)) && <button className="toast" onClick={() => {setNotice(''); setError('');}}>
      <span role="status">{error || notice}</span><Icon name="close" size={16}/>
    </button>}
    {popup && <Dialog onClose={close}>
      {popup === 'rules' ? <Rules/> : <>
        <h2 id="popup-title">{popup === 'cabo' ? 'Call Cabo?' : 'Leave this room?'}</h2>
        <p>{popup === 'cabo' ? 'Your cards will be protected. Finish this turn, then everyone else gets one last turn.' :
          playing ? 'You won’t be able to rejoin this round.' : 'You’ll go back to the main menu.'}</p>
        <div className="row">
          <button className="btn primary" onClick={() => { send(popup === 'cabo' ? 'CALL_CABO' : 'LEAVE_GAME'); close(); }}>
            {popup === 'cabo' ? 'Call Cabo' : 'Leave room'}
          </button>
          <button className="link" onClick={close}>Cancel</button>
        </div>
      </>}
    </Dialog>}
  </div>;
}

export default CaboCardGame;
