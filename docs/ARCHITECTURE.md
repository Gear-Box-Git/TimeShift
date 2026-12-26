# Architecture

An Electron app of plain ES modules, without a compile step. The game's page and the
match host load the same simulation files.

| Path | Role |
| --- | --- |
| `src/sim/` | Deterministic simulation. Pure, integer-only, shared by every other part. |
| `src/ai/` | AI players: from a match state to one player's input. Used by the host, solo matches and the menu. |
| `src/client/` | The page: menus, keyboard and mouse, canvas renderer, sound, solo matches. |
| `src/net/` | Wire protocol and the LAN client session (prediction and rollback). |
| `server/` | Match host: runs the authoritative simulation over WebSocket (`host.js`, `match-host.js`) and finds matches on the network (`discovery.js`). |
| `desktop/` | Electron main process: the window, and hosting and searching on the page's behalf. The page reaches it only through `preload.cjs`. |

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
  `names` has a name, or null for a free seat, per person in a LAN match.
- A LAN client that drops and reconnects receives the state, not the events it missed in between.
- `ended` is final: the session will not recover and the player returns to the menu.

`src/client/solo-session.js` exports `createSoloSession({ bots, level })`.
`src/net/lan-session.js` exports `createLanSession({ url, name, storage })`.

## Finding and joining a match

Creating a match starts a host inside the app, on port 47600 if it is free (TCP for the
match, UDP for the search). While the multiplayer screen is open, the app broadcasts a
question every second, and each host answers it with its name, port and free seats. Only the
host receives unasked-for traffic, so only its firewall has to allow the game.

The person who created the match plays through the same client as the one who joins.
Both sides send `PROTOCOL_VERSION`; raise it whenever messages or the simulation change, because
different versions cannot play together. Hosts accept WebSocket connections from the
app's own origin only, so that a web page cannot reach them.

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
