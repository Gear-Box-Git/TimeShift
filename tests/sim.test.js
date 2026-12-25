import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARENA, FIRE_COOLDOWN_TICKS, INPUT, INPUT_MASK, MAX_GHOSTS, PHASE, PLAYER_RADIUS,
  PROJECTILE_RADIUS, ROUND_TICKS, SCALE, SCORE_TO_WIN, TICK_RATE,
  cloneState, createMatch, deserializeState, hashState, serializeState, step,
} from '../src/sim/index.js';
import { createDuelist, createMasher, createRandom } from '../scripts/bots.js';

const HIT_DISTANCE = PLAYER_RADIUS + PROJECTILE_RADIUS;
const SHOT_REACH = 3 * SCALE; // longest projectile sub-step

/**
 * Plays until the match ends or `maxRounds` have finished. `inputsFor(state)`
 * gives the raw bytes for every tick, including those outside play.
 */
function play(inputsFor, { maxRounds = 14, onTick } = {}) {
  const state = createMatch();
  const script = [];
  while (state.phase !== PHASE.MATCH_OVER && state.round <= maxRounds) {
    const inputs = inputsFor(state);
    script.push(inputs);
    const before = onTick ? cloneState(state) : null;
    const events = step(state, inputs);
    onTick?.(state, events, before, inputs);
  }
  return { state, script };
}

const mashers = (seed) => {
  const players = [0, 1].map((i) => createMasher(createRandom(seed * 2 + i)));
  return () => players.map((p) => p());
};
const duelists = (seed) => {
  const players = [0, 1].map((i) => createDuelist(createRandom(seed * 2 + i), { dodges: false }));
  return (state) => players.map((p, i) => p(state, i));
};
// Aimed play for kills, random bytes for odd corners.
const MATCHES = [
  ...[1, 2, 3, 4].map((seed) => ({ name: `duelists ${seed}`, inputs: () => duelists(seed) })),
  ...[1, 2, 3].map((seed) => ({ name: `mashers ${seed}`, inputs: () => mashers(seed) })),
];

/** A match at the first playing tick, with characters moved by the caller. */
function playing(arrange = () => {}) {
  const state = createMatch();
  while (state.phase !== PHASE.PLAYING) step(state, [0, 0]);
  arrange(state);
  return state;
}
const put = (character, x, y, facing) => Object.assign(character, { x: x * SCALE, y: y * SCALE, facing });
const shot = (owner, x, y, facing, ghostRound = null) => ({
  id: 1000, owner, ghostRound, x: x * SCALE, y: y * SCALE, facing, age: 0,
});
const run = (state, ticks, inputs = [0, 0]) => {
  const events = [];
  for (let i = 0; i < ticks; i++) events.push(...step(state, inputs));
  return events;
};

function leaves(value, path = [], out = []) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) leaves(value[key], [...path, key], out);
  } else out.push([path, value]);
  return out;
}

/** Whether a segment passes through the inside of a rectangle (slab method). */
function crosses(x0, y0, x1, y1, box) {
  let enter = 0;
  let leave = 1;
  for (const [from, to, min, max] of [[x0, x1, box.x0, box.x1], [y0, y1, box.y0, box.y1]]) {
    if (from === to) {
      if (from <= min || from >= max) return false;
      continue;
    }
    const a = (min - from) / (to - from);
    const b = (max - from) / (to - from);
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter < leave;
}

test('every round runs exactly 10 seconds and records each tick of input', () => {
  assert.equal(ROUND_TICKS / TICK_RATE, 10);
  let played = [];
  let finished = 0;
  play(mashers(9), {
    maxRounds: 3,
    onTick(state, events, before, inputs) {
      if (before.phase === PHASE.PLAYING) played.push(inputs);
      if (!events.some((e) => e.type === 'roundOver')) return;
      assert.equal(played.length, ROUND_TICKS);
      for (const owner of [0, 1]) {
        const { length, inputs: recorded } = state.recordings[owner].at(-1);
        const death = state.kills.find((k) => k.victim === owner);
        assert.equal(length, death ? death.tick + 1 : ROUND_TICKS);
        const expected = played.map((bytes, t) => (t < length ? bytes[owner] & INPUT_MASK : 0));
        assert.deepEqual([...recorded], expected);
      }
      played = [];
      finished++;
    },
  });
  assert.equal(finished, 3);
});

test('ghosts repeat their round tick for tick, and nothing damages them', () => {
  let compared = 0;
  let overlaps = 0;
  let ghostKills = 0;
  for (const { inputs } of MATCHES) {
    const originals = new Map(); // "owner:round" -> what the live player did each tick
    play(inputs(), {
      onTick(state, events, before) {
        if (before.phase !== PHASE.PLAYING) return;
        const t = before.phaseTick;
        const shotBy = (owner, ghostRound) => {
          const e = events.find((f) => f.type === 'fire' && f.owner === owner && f.ghostRound === ghostRound);
          return e ? [e.x, e.y, e.facing] : null;
        };
        for (const p of state.players) {
          const key = `${p.owner}:${state.round}`;
          if (t === 0) originals.set(key, []);
          if (before.players[p.owner].alive) originals.get(key).push([p.x, p.y, p.facing, shotBy(p.owner, null)]);
        }
        for (const g of state.ghosts) {
          const original = originals.get(`${g.owner}:${g.round}`);
          const seen = [g.x, g.y, g.facing, shotBy(g.owner, g.round)];
          assert.deepEqual(seen, original[t] ?? [...original.at(-1).slice(0, 3), null], `tick ${t}`);
          // It fades only where its player was eliminated.
          assert.equal(g.alive, t + 1 < original.length || original.length === ROUND_TICKS);
          compared++;
          if (!g.alive) continue;
          overlaps += state.projectiles.filter((p) => p.owner !== g.owner
            && Math.hypot(p.x - g.x, p.y - g.y) <= HIT_DISTANCE).length;
        }
        ghostKills += events.filter((e) => e.type === 'eliminated' && e.ghostRound !== null).length;
      },
    });
  }
  assert.ok(compared > 50000, `${compared} ghost ticks compared`);
  assert.ok(overlaps > 100, 'enemy shots passed through ghosts');
  assert.ok(ghostKills > 5, 'ghosts eliminated players');
});

test('state stays legal at every tick of fuzzed play', () => {
  const outside = (c) => c.x < PLAYER_RADIUS || c.y < PLAYER_RADIUS
    || c.x > ARENA.width - PLAYER_RADIUS || c.y > ARENA.height - PLAYER_RADIUS;
  const inWall = (c) => ARENA.walls.some((w) => c.x + PLAYER_RADIUS > w.x0 && c.x - PLAYER_RADIUS < w.x1
    && c.y + PLAYER_RADIUS > w.y0 && c.y - PLAYER_RADIUS < w.y1);
  // Sub-steps may shave less than one sub-step off a corner, never more.
  const cores = ARENA.walls.map((w) => ({
    x0: w.x0 + SHOT_REACH, x1: w.x1 - SHOT_REACH, y0: w.y0 + SHOT_REACH, y1: w.y1 - SHOT_REACH,
  }));
  for (const { name, inputs } of MATCHES) {
    play(inputs(), {
      onTick(state, events, before) {
        const at = `${name}, round ${state.round}, tick ${state.phaseTick}`;
        for (const c of [...state.players, ...state.ghosts]) {
          assert.ok(!outside(c) && !inWall(c), `character out of bounds: ${at}`);
        }
        for (const p of state.projectiles) {
          const from = before.projectiles.find((q) => q.id === p.id);
          if (!from || before.phase !== PHASE.PLAYING) continue;
          assert.ok(!cores.some((w) => crosses(from.x, from.y, p.x, p.y, w)), `shot through a wall: ${at}`);
          const enemy = state.players[1 - p.owner];
          if (!enemy.alive) continue;
          const [dx, dy] = [p.x - from.x, p.y - from.y];
          const along = Math.max(0, Math.min(1, ((enemy.x - from.x) * dx + (enemy.y - from.y) * dy) / (dx * dx + dy * dy)));
          const distance = Math.hypot(from.x + along * dx - enemy.x, from.y + along * dy - enemy.y);
          assert.ok(distance > HIT_DISTANCE - 32, `shot through a player: ${at}`);
        }
        // The full walk is slow, so sample it; events catch every shot and hit.
        for (const [path, value] of leaves(state.tick % 50 ? [events, state.players, state.ghosts, state.projectiles] : serializeState(state))) {
          if (typeof value === 'number') assert.ok(Number.isSafeInteger(value), `${path.join('.')} = ${value}: ${at}`);
        }
        const [a, b] = state.scores;
        const decided = Math.max(a, b) >= SCORE_TO_WIN && a !== b;
        assert.equal(state.phase === PHASE.MATCH_OVER, decided, at);
        assert.equal(state.winner, decided ? (a > b ? 0 : 1) : null);
      },
    });
  }
});

test('each round starts from a clean arena with at most four ghosts a side', () => {
  let resets = 0;
  for (const { inputs } of MATCHES) {
    play(inputs(), {
      onTick(state, events) {
        if (!events.some((e) => e.type === 'arenaReset')) return;
        resets++;
        // Apart from match progress, this must be a brand new match.
        const { round, tick, scores, recordings } = state;
        const kept = Array.from({ length: Math.min(MAX_GHOSTS, round - 1) }, (_, i) => round - 1 - i).reverse();
        for (const list of recordings) assert.deepEqual(list.map((r) => r.round), kept);
        const fresh = createMatch();
        const ghosts = kept.flatMap((r) => fresh.players.map((p) => ({ ...p, round: r })));
        assert.deepEqual(state, { ...fresh, round, tick, scores, recordings, ghosts });
      },
    });
  }
  assert.ok(resets > 30);
});

test('swapping sides gives the mirrored match', () => {
  const swapBits = (byte, a, b) => (byte & ~(a | b)) | (byte & a ? b : 0) | (byte & b ? a : 0);
  const rotate = (byte) => swapBits(swapBits(byte, INPUT.UP, INPUT.DOWN), INPUT.LEFT, INPUT.RIGHT);
  const picture = (state, mirrored) => {
    const seat = (owner) => (mirrored ? 1 - owner : owner);
    const place = (o) => (mirrored
      ? [ARENA.width - o.x, ARENA.height - o.y, (o.facing + 4) % 8] : [o.x, o.y, o.facing]);
    const sorted = (list) => list.map((item) => JSON.stringify(item)).sort();
    return {
      phase: [state.phase, state.phaseTick, state.round],
      scores: mirrored ? [...state.scores].reverse() : state.scores,
      winner: state.winner === null ? null : seat(state.winner),
      characters: sorted([...state.players, ...state.ghosts]
        .map((c) => [seat(c.owner), c.round ?? 0, ...place(c), c.cooldown, c.moving, c.alive])),
      projectiles: sorted(state.projectiles.map((p) => [seat(p.owner), p.ghostRound, ...place(p), p.age])),
      kills: sorted(state.kills.map((k) => [k.tick, seat(k.victim), k.ghostRound])),
    };
  };
  for (const { name, inputs } of MATCHES) {
    const { state, script } = play(inputs(), { maxRounds: 8 });
    const original = createMatch();
    const mirrored = createMatch();
    script.forEach(([a, b], i) => {
      step(original, [a, b]);
      step(mirrored, [rotate(b), rotate(a)]);
      if (i % 5 === 0) assert.deepEqual(picture(mirrored, true), picture(original, false), `${name}, step ${i}`);
    });
    assert.equal(hashState(original), hashState(state));
    assert.deepEqual(picture(mirrored, true), picture(original, false), name);
  }
});

test('clone, JSON and rollback all rejoin straight play', () => {
  const rand = createRandom(77);
  for (const { inputs } of [MATCHES[0], MATCHES[4]]) {
    const { state: expected, script } = play(inputs(), { maxRounds: 7 });
    let live = createMatch();
    for (let i = 0; i < script.length;) {
      const saved = cloneState(live);
      const savedHash = hashState(saved);
      // Predict wrongly, then return to the saved state and replay the truth.
      const ahead = 1 + rand(60);
      for (let n = 0; n < ahead; n++) step(live, [rand(64), rand(64)]);
      assert.equal(hashState(saved), savedHash, 'a clone is independent of its source');
      live = rand(2) ? saved : deserializeState(JSON.parse(JSON.stringify(serializeState(saved))));
      assert.equal(hashState(live), savedHash);
      for (let n = 0; n < ahead && i < script.length; n++) step(live, script[i++]);
    }
    assert.deepEqual(live, expected);
  }
});

test('the hash notices a change to any part of the state', () => {
  const { state } = play(duelists(1), { maxRounds: 3 });
  Object.assign(state, { kills: [{ tick: 3, victim: 1, ghostRound: null }], projectiles: [shot(0, 50, 50, 0)] });
  const hash = hashState(state);
  const data = serializeState(state);
  for (const [path, value] of leaves(data)) {
    if (/^\d+$/.test(path.at(-1)) && Number(path.at(-1)) % 97) continue; // sample the input bytes
    const parent = path.slice(0, -1).reduce((node, key) => node[key], data);
    parent[path.at(-1)] = typeof value === 'number' ? value + 1 : typeof value === 'boolean' ? !value : 7;
    assert.notEqual(hashState(deserializeState(data)), hash, path.join('.'));
    parent[path.at(-1)] = value;
  }
});

test('golden match: this script gives this result on every platform and version', () => {
  // If you meant to change the simulation or arena, update the values. LAN
  // players on different versions would drift apart.
  const { state } = play(mashers(2024), { maxRounds: 10 });
  assert.deepEqual([hashState(state), state.tick, state.scores], [1961186174, 7650, [0, 3]]);
});

test('point-blank and long shots hit in all eight directions', () => {
  for (let facing = 0; facing < 8; facing++) {
    const [dx, dy] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]][facing];
    for (const distance of [0, 20, 60]) {
      const state = playing((s) => {
        put(s.players[0], 600, 330, facing);
        put(s.players[1], 600 + dx * distance, 330 + dy * distance, 0);
      });
      run(state, 12, [INPUT.FIRE, 0]);
      assert.equal(state.players[1].alive, false, `facing ${facing} at ${distance}`);
      assert.deepEqual(state.scores, [1, 0]);
    }
  }
});

test('holding fire shoots at once, then once per cooldown', () => {
  const state = playing();
  const ticks = [];
  for (let t = 0; t < 3 * FIRE_COOLDOWN_TICKS; t++) {
    if (step(state, [INPUT.FIRE, 0]).some((e) => e.type === 'fire')) ticks.push(t);
  }
  assert.deepEqual(ticks, [0, FIRE_COOLDOWN_TICKS, 2 * FIRE_COOLDOWN_TICKS]);
});

test('cover: a player against the far side of any wall is safe', () => {
  for (const w of ARENA.walls) {
    const [cx, cy] = [(w.x0 + w.x1) / 2 / SCALE, (w.y0 + w.y1) / 2 / SCALE];
    const [hw, hh] = [(w.x1 - w.x0) / 2 / SCALE, (w.y1 - w.y0) / 2 / SCALE];
    for (const [facing, dx, dy] of [[0, 1, 0], [4, -1, 0], [2, 0, 1], [6, 0, -1]]) {
      const state = playing((s) => {
        put(s.players[1], cx + dx * (hw + 14), cy + dy * (hh + 14), 0);
        s.projectiles.push(shot(0, cx - dx * (hw + 30), cy - dy * (hh + 30), facing));
      });
      run(state, 30);
      assert.equal(state.projectiles.length, 0);
      assert.equal(state.players[1].alive, true);
    }
  }
});

test('collision priority: a wall beats a player reached in the same sub-step', () => {
  // Skims the top edge of player 1's cover while touching a player above it.
  const w = ARENA.walls[0];
  const state = playing((s) => {
    Object.assign(s.players[1], { x: w.x0 + PLAYER_RADIUS, y: w.y0 - PLAYER_RADIUS });
    s.projectiles.push({ ...shot(0, 0, 0, 0), x: w.x0 - 1, y: w.y0 });
  });
  const events = run(state, 1);
  assert.deepEqual(events.map((e) => e.type), ['wallHit']);
  assert.equal(state.players[1].alive, true);
});

test('friendly shots, live or ghost, pass through; enemy ghost shots score for their owner', () => {
  const aimed = (owner, ghostRound) => playing((s) => {
    put(s.players[0], 600, 330, 0);
    s.projectiles.push(shot(owner, 560, 330, 0, ghostRound));
  });
  for (const ghostRound of [null, 1]) {
    const own = aimed(0, ghostRound);
    run(own, 10);
    assert.equal(own.players[0].alive, true);
    assert.equal(own.projectiles.length, 1);
  }
  const enemy = aimed(1, 3);
  const [kill] = run(enemy, 10).filter((e) => e.type === 'eliminated');
  assert.deepEqual([kill.victim, kill.by, kill.ghostRound], [0, 1, 3]);
  assert.deepEqual(enemy.scores, [0, 1]);
});

test('two shots landing together score once, and an eliminated player is out for the round', () => {
  const state = playing((s) => {
    put(s.players[0], 600, 330, 0);
    s.projectiles.push(shot(1, 570, 330, 0), { ...shot(1, 630, 330, 4, 1), id: 1001 });
  });
  run(state, 5);
  assert.deepEqual(state.scores, [0, 1]);
  const { x } = state.players[0];
  const events = run(state, 60, [INPUT.RIGHT | INPUT.FIRE, 0]);
  assert.equal(state.players[0].x, x);
  assert.ok(!events.some((e) => e.type === 'fire'));
  assert.equal(state.phase, PHASE.PLAYING);
});

test('first to five wins at once; a trade to 5-5 plays on until someone leads', () => {
  const duel = (scores) => (s) => {
    s.scores = scores;
    put(s.players[0], 600, 330, 0);
    put(s.players[1], 660, 330, 4);
  };
  const win = playing(duel([4, 4]));
  const events = run(win, 12, [INPUT.FIRE, 0]);
  assert.equal(win.phase, PHASE.MATCH_OVER);
  assert.deepEqual([win.scores, win.winner, events.at(-1).type], [[5, 4], 0, 'matchOver']);
  const hash = hashState(win);
  assert.deepEqual(run(win, 5, [INPUT.FIRE, INPUT.FIRE]), []);
  assert.equal(hashState(win), hash, 'a finished match no longer changes');

  const trade = playing(duel([4, 4]));
  run(trade, 12, [INPUT.FIRE, INPUT.FIRE]);
  assert.deepEqual([trade.scores, trade.phase, trade.winner], [[5, 5], PHASE.PLAYING, null]);
  while (trade.round === 1 || trade.phase !== PHASE.PLAYING) step(trade, [0, 0]);
  duel([5, 5])(trade);
  trade.ghosts = [];
  run(trade, 12, [0, INPUT.FIRE]);
  assert.deepEqual([trade.scores, trade.winner], [[5, 6], 1]);
});
