# Time Shift

A two-player arena duel in ten-second rounds. Every round you play comes back as a ghost that repeats it exactly, shots included, so by round five you are fighting your opponent and four of their past selves.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later and a keyboard.

```sh
npm install
npm start
```

Open <http://localhost:3000>.

- **One keyboard:** choose **Play on this keyboard**.
- **Two computers:** both choose **Play over LAN**. The second computer opens the network address that `npm start` prints. If it cannot connect, allow Node.js (TCP port 3000) through the host's firewall and check that both are on the same network.

To use another port, run `PORT=3001 npm start` (in PowerShell: `$env:PORT=3001; npm start`).

## Controls

| | Player 1 | Player 2 |
| --- | --- | --- |
| Move and aim | W A S D | Arrow keys |
| Fire | F or Space | K or Enter |
| Hold aim while moving | G | L |

M mutes the sound. Escape opens the menu. Over LAN, either layout works.

## Rules

- One hit eliminates and scores a point. The first to 5 wins. If a trade makes it 5–5, play goes on until someone leads.
- A round always lasts 10 seconds. If you are eliminated, you are out until the next one.
- Each finished round adds a ghost for both players. You keep your latest four.
- Ghosts cannot be hurt, but enemy ghosts' shots can eliminate you. Your own shots and your ghosts' shots cannot.
- Walls stop every shot.

## Development

| Command | What it does |
| --- | --- |
| `npm test` | Runs all tests |
| `npm run build` | Writes `dist/time-shift.html`, one file that plays local matches without a server |
| `node scripts/balance.js` | Plays bot matches and checks spawn safety; takes a few minutes. Run it after changing the arena or tuning |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes how the code is organised.
