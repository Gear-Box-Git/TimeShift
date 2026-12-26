# Time Shift

An arena shooter in ten-second rounds, against a friend, AI, or both. Every round you play comes back as a ghost that repeats it exactly, shots included, so by round five every opponent brings four of their past selves.

## Install

Time Shift is a desktop game for 64-bit Windows. Run `TimeShift-Setup.exe`; it installs without questions, starts the game and adds a shortcut. Each CI run on `main` attaches a tested installer.

The installer is not signed, so Windows SmartScreen may warn: choose **More info**, then **Run anyway**.

## Play

- **Alone:** choose one to three AI players and their skill, then **Play against AI**.
- **With a friend on the same network:** both computers need the game. Both choose **Multiplayer**; one chooses **Create a match**, the other clicks it in the list. Up to two AI players can be added while waiting, from the Escape menu, or before a rematch; they join with the next match.

F11 or Alt+Enter switches between full screen and a window.

### The match is not in the list

- On the computer that created the match, Windows asks once about network access: choose **Allow**. If that was missed, allow **Time Shift** under *Allow an app through Windows Firewall*, for the type of network you are on.
- Both computers must be on the same network and have the same version of the game. Guest Wi-Fi often keeps computers apart.
- Under **Match not in the list?**, type the address that the waiting screen shows on the other computer. This helps on networks that block the search.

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

You need [Node.js](https://nodejs.org) 22.12 or later. Run `npm install` first.

| Command | What it does |
| --- | --- |
| `npm start` | Starts the game from the source, on any system |
| `npm test` | Runs the tests of the simulation, AI and networking |
| `npm run test:app` | Plays two copies of the app against each other. Add `-- <path>` to test an installed one |
| `npm run build` | Writes `dist/TimeShift-Setup.exe`. Run it on Windows |
| `node scripts/balance.js` | Plays AI matches and prints how they went. Run it after changing the arena, the tuning or the AI |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes how the code is organised.
