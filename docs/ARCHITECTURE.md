# Architecture

Plain ES modules, no build step. The browser loads the same files Node runs.

| Path | Role |
| --- | --- |
| `src/sim/` | Deterministic simulation. Pure, integer-only, shared by every other part. |
| `src/client/` | Browser: menus, keyboard, canvas renderer, sound, local mode. |
| `src/net/` | Wire protocol and the LAN client session (prediction and rollback). |
| `server/` | Node host: serves the files, runs the authoritative simulation over WebSocket. `index.js` is `npm start`; `windows.js` is the entry point of `TimeShift.exe`. |

## Sessions

The app drives local and LAN games through one interface, a *session*:

```js
session.update(nowMs, inputs) // once per animation frame. inputs: [byte, byte],
                              // the two keyboard schemes. LAN ORs them together.
session.view()                // { state, previous, alpha, localPlayers, status }
session.drainEvents()         // sim events since the last call, each exactly once
session.rematch()             // valid once the match is over
session.destroy()
```

- `state` and `previous` are consecutive sim states (`previous` may equal
  `state`); the renderer interpolates between them by `alpha` (0 to 1).
  `state` is null until a match exists.
- `localPlayers` is the list of player indexes on this machine: `[0, 1]` locally, `[0]` or `[1]` on LAN.
- `status` is `{ kind, message, latencyMs, rematchVotes }`. `kind` is one of
  `playing`, `connecting`, `waiting` (for an opponent), `paused` (opponent
  dropped), `reconnecting` (we dropped), `resuming` (everyone is back; `message`
  counts down a short synchronised delay), `full`, `ended`. Everything but `playing` is
  shown as an overlay with `message`. `latencyMs` is null locally.
  `rematchVotes` is `[bool, bool]`.
- A LAN client that drops and reconnects receives the state, not the events it missed in between.
- `ended` is final: the session will not recover and the player returns to the menu.

`src/client/local-session.js` exports `createLocalSession()`.
`src/net/lan-session.js` exports `createLanSession({ url, storage })`.

## Rules the brief left open

- One hit eliminates. An eliminated player is out until the next round; the round still runs its full 10 seconds, so the survivor keeps recording.
- A player's own shots and their ghosts' shots never hurt them. Enemy ghosts' shots do, and score for the enemy.
- Characters do not block each other. If they did, ghosts could not repeat their rounds.
- A ghost fades at the tick where its player was eliminated.
- Beyond four ghosts, a player's oldest is dropped.
- If a trade takes both players to 5 on the same tick, play continues until someone leads.
