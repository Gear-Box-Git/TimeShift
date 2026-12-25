# Time Shift

An arena shooter in ten-second rounds, against a friend, AI, or both. Every round you play comes back as a ghost that repeats it exactly, shots included, so by round five every opponent brings four of their past selves.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later, a keyboard and a mouse.

```sh
npm install
npm start
```

Open <http://localhost:3000>.

- **Alone:** choose one to three AI players and their skill, then **Play against AI**.
- **Two computers:** both choose **Play over LAN**. The second computer opens the network address that `npm start` prints. If it cannot connect, allow Node.js (TCP port 3000) through the host's firewall and check that both are on the same network. Either player can add up to two AI players while waiting, from the Escape menu, or before a rematch; they join with the next match.

### Windows program

`TimeShift.exe` plays both modes without Node.js. Double-click it and keep its text window open while you play. For LAN play, only one computer needs it; the other opens the address it shows in a browser. If Windows asks, allow access on private networks.

The program is not signed, so Windows SmartScreen may warn the first time: choose **More info**, then **Run anyway**. Each CI run attaches a tested build, and `npm run build:exe` makes one.

### Another port

To use another port with `npm start`, run `PORT=3001 npm start` (in PowerShell: `$env:PORT=3001; npm start`).

## Controls

| | |
| --- | --- |
| Move | W A S D or the arrow keys |
| Aim | Point with the mouse |
| Fire | Left mouse button or Space |

M mutes the sound. Escape pauses a solo match, or opens the match menu over LAN.

## Rules

- One hit eliminates and scores a point. It is every player for themselves, and the first to 5 wins. If a trade ties the lead at 5, play goes on until someone leads.
- A round always lasts 10 seconds. If you are eliminated, you are out until the next one.
- Each finished round adds a ghost for every player. You keep your latest four.
- Ghosts cannot be hurt, but enemy ghosts' shots can eliminate you. Your own shots and your ghosts' shots cannot.
- Walls stop every shot.

## Development

| Command | What it does |
| --- | --- |
| `npm test` | Runs all tests |
| `npm run build` | Writes `dist/time-shift.html`, one file that plays against AI without a server |
| `npm run build:exe` | Writes `dist/TimeShift.exe` for 64-bit Windows, from any system. Needs Node.js 22 and internet access |
| `node scripts/balance.js` | Plays AI matches and prints how they went. Run it after changing the arena, the tuning or the AI |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes how the code is organised.
