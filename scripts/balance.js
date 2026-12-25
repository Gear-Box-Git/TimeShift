// Bot matches and spawn-survival search. Run after changing the arena or tuning:
//   node scripts/balance.js [matches]
import {
  ARENA, DIRECTIONS, INPUT, PHASE, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_SPEED_DIAGONAL,
  PROJECTILE_RADIUS, SCALE, TICK_RATE, cloneState, createMatch, step,
} from '../src/sim/index.js';
import { blocked, createDuelist, createRandom } from './bots.js';

const MAX_ROUNDS = 40;
const count = Number(process.argv[2] ?? 40);

function playMatch(seed, options) {
  const state = createMatch();
  const bots = [0, 1].map((i) => createDuelist(createRandom(seed * 2 + i), options[i]));
  const kills = [];
  while (state.phase !== PHASE.MATCH_OVER && state.round <= MAX_ROUNDS) {
    const t = state.phaseTick;
    const inputs = state.phase === PHASE.PLAYING ? bots.map((bot, i) => bot(state, i)) : [0, 0];
    for (const e of step(state, inputs)) if (e.type === 'eliminated') kills.push({ ...e, t, round: state.round });
  }
  return { state, kills };
}

function report(name, options) {
  const results = Array.from({ length: count }, (_, i) => playMatch(i, options));
  const rounds = results.map((r) => r.state.round).sort((a, b) => a - b);
  const kills = results.flatMap((r) => r.kills);
  const share = (n) => `${((100 * n) / kills.length).toFixed(1)}%`;
  console.log(`\n${name}: ${count} matches`);
  console.log(`  wins ${[0, 1].map((p) => results.filter((r) => r.state.winner === p).length).join(' - ')}, unfinished after ${MAX_ROUNDS} rounds ${results.filter((r) => r.state.winner === null).length}`);
  console.log(`  rounds: median ${rounds[count >> 1]}, longest ${rounds.at(-1)}`);
  console.log(`  kills: ${kills.length}, by ghosts ${share(kills.filter((k) => k.ghostRound !== null).length)}, in the first second ${share(kills.filter((k) => k.t < TICK_RATE).length)}, first two ${share(kills.filter((k) => k.t < 2 * TICK_RATE).length)}`);
}

// A random enemy opening: a few legs of movement with fire held from some point on.
function randomOpening(rand) {
  const directions = [INPUT.UP, INPUT.DOWN, INPUT.LEFT, INPUT.UP | INPUT.LEFT, INPUT.DOWN | INPUT.LEFT];
  const legs = Array.from({ length: 5 }, () => [directions[rand(5)] | (rand(3) ? 0 : INPUT.LOCK), 5 + rand(50)]);
  const from = rand(40);
  return legs.flatMap(([input, ticks]) => Array(ticks).fill(input)).map((input, t) => (t >= from ? input | INPUT.FIRE : input));
}

function startRound(state) {
  while (state.phase !== PHASE.PLAYING) step(state, [0, 0]);
}

// The random openings that send a shot close to player 1's spawn, soonest first.
function hostileOpenings(rand, ticks, tries) {
  const start = createMatch();
  startRound(start);
  const [spawn] = ARENA.spawns;
  const found = [];
  let idleHits = 0;
  for (let i = 0; i < tries; i++) {
    const inputs = randomOpening(rand);
    const state = cloneState(start);
    let near = null;
    for (let t = 0; t < ticks && state.players[0].alive; t++) {
      step(state, [0, inputs[t] ?? 0]);
      if (near === null && state.projectiles.some((p) => Math.hypot(p.x - spawn.x, p.y - spawn.y) < 80 * SCALE)) near = t;
    }
    if (near !== null) found.push({ inputs, near });
    if (!state.players[0].alive) idleHits++;
  }
  return { pool: found.sort((a, b) => a.near - b.near), idleHits };
}

// Exact threats from four enemy ghosts, then a search over player 0's
// possible paths. Positions are merged on a grid of one step (coarser, and a step
// could not leave its cell) and thinned out, but never invented: survival is real.
function spawnSearch(openings, ticks) {
  const state = createMatch();
  for (const { inputs } of openings) {
    const round = state.round;
    while (state.round === round) {
      state.players[0].alive = false; // keep the live match out of the way
      step(state, [0, state.phase === PHASE.PLAYING ? inputs[state.phaseTick] ?? 0 : 0]);
    }
  }
  startRound(state);
  state.players[0].alive = false;
  const reach = (PLAYER_RADIUS + PROJECTILE_RADIUS + 9 * SCALE) ** 2; // plus a tick of travel
  const cell = PLAYER_SPEED;
  const limit = 3000;
  let frontier = [ARENA.spawns[0]];
  for (let t = 0; t < ticks; t++) {
    step(state, [0, 0]);
    const safe = (x, y) => state.projectiles.every((p) => (p.x - x) ** 2 + (p.y - y) ** 2 > reach);
    const next = new Map();
    for (const from of frontier) {
      for (const [dx, dy] of [[0, 0], ...DIRECTIONS]) {
        const speed = dx && dy ? PLAYER_SPEED_DIAGONAL : PLAYER_SPEED;
        const to = { x: from.x + dx * speed, y: from.y + dy * speed };
        const key = Math.round(to.x / cell) * 1000 + Math.round(to.y / cell);
        if (!next.has(key) && !blocked(to.x, to.y, PLAYER_RADIUS) && safe(to.x, to.y)) next.set(key, to);
      }
    }
    const every = Math.ceil(next.size / limit);
    frontier = [...next.values()].filter((_, i) => i % every === 0);
    if (frontier.length === 0) return t;
  }
  return null;
}

report('Dodging bots', [{}, {}]);
report('Bots that never dodge', [{ dodges: false }, { dodges: false }]);
report('Dodging (player 1) against not', [{}, { dodges: false }]);

const ticks = 5 * TICK_RATE;
const rand = createRandom(1);
const tries = 40000;
const { pool, idleHits } = hostileOpenings(rand, ticks, tries);
console.log(`\nSpawn, first ${ticks / TICK_RATE} s, ${tries} random enemy openings`);
console.log(`  ${idleHits} hit a player who never moves; ${pool.length} send a shot within 80 px of the spawn, earliest at ${pool.length ? (pool[0].near / TICK_RATE).toFixed(2) : '-'} s`);
const pick = (list) => Array.from({ length: 4 }, () => list[rand(list.length)]);
const early = pool.slice(0, 40);
for (const [name, list] of [['any of them', pool], ['the 40 earliest', early]]) {
  if (list.length === 0) break;
  const trapped = Array.from({ length: count }, () => spawnSearch(pick(list), ticks)).filter((t) => t !== null);
  console.log(`  four ghosts from ${name}: no escape in ${trapped.length} of ${count} sets`);
}
