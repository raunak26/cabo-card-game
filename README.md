# Cabo Card Game

Online multiplayer Cabo built with React, TypeScript, and a small WebSocket server.

## Rules Covered
- Each player starts with four hidden cards in a 2x2 layout.
- Each round starts with one private look at your top two cards. Select **Hide my cards** when ready. Play starts when everyone has hidden their cards.
- Hands stay face down until scoring. Peeks are temporary and private, and swapped-in cards do not stay visible.
- Lowest total score wins.
- Aces are 1, numbered cards use face value, red kings are -1, and black kings are 13.
- 7/8 peek at one of your own cards.
- 9/10 peek at another player's card.
- J/Q blind-switch one of your cards with another player's card.
- Black king lets you inspect both cards before choosing whether to switch.
- After drawing, you either keep the card by swapping it into your hand or discard it for its action. You cannot do both.
- Players can try to match the top discard by rank only. Wrong guesses draw a penalty card.
- After Cabo is called, every other player gets exactly one turn, then all cards reveal and scores are counted.

## Run Locally
Install dependencies:

```bash
npm install
```

Start the WebSocket server:

```bash
npm run server
```

Start the React app in a second terminal:

```bash
npm start
```

The development client connects to `ws://localhost:8080`.

## Online play
Open [Cabo](https://cabo-card-game-nine.vercel.app), create a room and select
**Copy room link** in the lobby. Friends can open the link, choose a nickname
and select **Join room**. They can also enter the six-character room code
manually on the same site. Invite links only work before the game starts.

Refresh the original tab or reconnect within five minutes to resume automatically.
Your hand, turn and pending draw or action stay at the table. Hidden opening
cards stay hidden. **Leave** releases your seat immediately. A new tab, a
different device or a nickname alone cannot reclaim a seat.

Production uses a same-origin secure WebSocket at `/api/ws` on Vercel Fluid
compute. The function uses Vercel Queues in `iad1` with project OIDC, not
browser credentials. Each worker follows the room's versioned snapshots,
retained for one hour. They contain the private game state, while browsers
only receive individual player views. The tab keeps only the room code,
player ID and private seat token in session storage. With storage blocked,
network retries still work, but a refresh cannot recover the seat. The server
allows five minutes plus a heartbeat interval for recovery. Rooms are temporary,
not saved games.

Run `npm test -- --watchAll=false --runInBand` for local game tests and
multi-worker WebSocket tests with a simulated queue.

## Build
```bash
npm run build
```
