# Architecture

Plain ES modules, no build step. The browser loads the same files Node runs.

| Path | Role |
| --- | --- |
| `src/sim/` | Deterministic simulation. Pure, integer-only, shared by every other part. |
| `src/ai/` | AI players: from a match state to one player's input. Used by the host, solo matches and the menu. |
| `src/client/` | Browser: menus, keyboard and mouse, canvas renderer, sound, solo matches. |
| `src/net/` | Wire protocol and the LAN client session (prediction and rollback). |
| `server/` | Node host: serves the files, runs the authoritative simulation over WebSocket. `index.js` is `npm start`; `windows.js` is the entry point of `TimeShift.exe`. |

## Sessions

The app drives solo and LAN matches through one interface, a *session*:

```js
session.update(nowMs, input)        // once per animation frame, see src/sim/input.js
session.view()                      // { state, previous, alpha, you, status }
session.drainEvents()               // sim events since the last call, each exactly once
session.configure({ bots, level })  // AI players from the next match on
session.rematch()                   // valid once the match is over
session.destroy()
```

- `state` and `previous` are consecutive sim states (`previous` may equal
  `state`); the renderer interpolates between them by `alpha` (0 to 1).
  `state` is null until a match exists.
- `you` is the index of the player on this machine, or null before a seat is assigned.
- `status` is `{ kind, message, latencyMs, rematchVotes, setup }`. `kind` is one of
  `playing`, `connecting`, `waiting` (for an opponent), `paused` (opponent
  dropped), `reconnecting` (we dropped), `resuming` (everyone is back; `message`
  counts down a short synchronised delay), `full`, `ended`. Everything but `playing` is
  shown as an overlay with `message`. `latencyMs` is null in a solo match.
  `rematchVotes` has a boolean per person. `setup` is the `{ bots, level }` of the next match.
- A LAN client that drops and reconnects receives the state, not the events it missed in between.
- `ended` is final: the session will not recover and the player returns to the menu.

`src/client/solo-session.js` exports `createSoloSession({ bots, level })`.
`src/net/lan-session.js` exports `createLanSession({ url, storage })`.

## AI players

A match has up to four seats: people first, then AI. AI players are not part of the
simulation. Whoever runs the match (the LAN host, or the solo session) asks each
bot for an input every tick and feeds it in like a person's. LAN clients get those
inputs from the host along with everyone else's, so bots may use randomness.

## Rules the brief left open

- One hit eliminates. An eliminated player is out until the next round; the round still runs its full 10 seconds, so the survivor keeps recording.
- Every player is against every other, AI included.
- A player's own shots and their ghosts' shots never hurt them. Enemy ghosts' shots do, and score for the enemy.
- Characters do not block each other. If they did, ghosts could not repeat their rounds.
- A ghost fades at the tick where its player was eliminated.
- Beyond four ghosts, a player's oldest is dropped.
- If a trade leaves the lead tied at 5 or more, play continues until one player leads.
