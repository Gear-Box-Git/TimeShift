// Deterministic match simulation. No clocks, randomness, floats or I/O: the next
// state depends only on the current state and the players' inputs.
//
// Order of work within a playing tick:
//   1. Active players turn, move and fire, in seat order.
//   2. Ghosts turn, move and fire, from their recordings (oldest round first).
//   3. Projectiles advance in sub-steps, in spawn order. In each sub-step a wall
//      hit is resolved before a player hit, so cover always wins.
//   4. Eliminations are applied together, so players can trade.
//
// Characters collide only with walls, never with each other. A character's path
// and shots therefore depend on nothing but its own inputs, which is what makes
// a ghost repeat its original round exactly whatever else is happening.
import {
  COUNTDOWN_TICKS, FIRE_COOLDOWN_TICKS, MAX_GHOSTS, MAX_PLAYERS,
  PHASE, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_SPEED_DIAGONAL, PROJECTILE_RADIUS,
  PROJECTILE_STEP, PROJECTILE_SUBSTEPS, ROUND_OVER_TICKS, ROUND_TICKS, SCORE_TO_WIN,
} from './constants.js';
import { AIM_STEPS, INPUT, INPUT_MASK, aimOf, encodeInput } from './input.js';
import { ARENA } from './arena.js';

const HIT_DISTANCE_SQUARED = (PLAYER_RADIUS + PROJECTILE_RADIUS) ** 2;

// How far a shot moves per sub-step for each aim. Rounding hides any difference
// in the last digit of sine between browsers. The second half is the first one
// negated, so that opposite shots are exact opposites.
const SHOT_STEPS = [];
for (let aim = 0; aim < AIM_STEPS; aim++) {
  const angle = (aim / AIM_STEPS) * 2 * Math.PI;
  const [x, y] = aim < AIM_STEPS / 2
    ? [Math.round(Math.cos(angle) * PROJECTILE_STEP), Math.round(Math.sin(angle) * PROJECTILE_STEP)]
    : SHOT_STEPS[aim - AIM_STEPS / 2].map((v) => -v);
  SHOT_STEPS.push(Object.freeze([x + 0, y + 0])); // + 0 turns -0 into 0
}

/** Movement of a shot in one tick, as [x, y]. */
export const shotVelocity = (aim) => SHOT_STEPS[aim].map((v) => v * PROJECTILE_SUBSTEPS);

/** A player's input before they have touched anything. */
export const neutralInput = (player) => encodeInput(0, ARENA.spawns[player].facing);

/** A free-for-all. The first `humans` players are people, the rest AI. */
export function createMatch({ humans = 2, bots = 0 } = {}) {
  const count = humans + bots;
  if (count < 2 || count > MAX_PLAYERS) throw new RangeError(`A match cannot have ${count} players`);
  const perPlayer = (create) => Array.from({ length: count }, create);
  const state = {
    humans,
    tick: 0, // ticks since the match began, across all phases
    phase: PHASE.COUNTDOWN,
    phaseTick: 0, // ticks since the phase began; the round clock while playing
    round: 1,
    scores: perPlayer(() => 0),
    winner: null,
    players: [],
    ghosts: [],
    projectiles: [],
    nextProjectileId: 1,
    kills: [], // this round's eliminations: { tick, victim, by, ghostRound }
    // Finished rounds per player, oldest first: { round, length, inputs }.
    // Never mutated once added, so clones share them.
    recordings: perPlayer(() => []),
    // This round's inputs so far. recordedLength stops growing at elimination.
    current: perPlayer(() => new Uint16Array(ROUND_TICKS)),
    recordedLength: perPlayer(() => 0),
  };
  resetArena(state);
  return state;
}

/**
 * Advances the match by one tick, mutating `state`.
 * @param inputs one input per player
 * @returns events that happened in this tick, for effects and sound
 */
export function step(state, inputs) {
  const events = [];
  if (state.phase === PHASE.MATCH_OVER) return events;
  state.tick++;

  if (state.phase === PHASE.PLAYING) {
    stepPlaying(state, inputs, events);
    return events;
  }

  if (state.phase === PHASE.COUNTDOWN) {
    // Only for show, so that players see their aim before the round begins.
    for (const player of state.players) player.facing = aimOf(inputs[player.owner]);
  }
  state.phaseTick++;
  if (state.phase === PHASE.COUNTDOWN && state.phaseTick >= COUNTDOWN_TICKS) {
    setPhase(state, PHASE.PLAYING);
    events.push({ type: 'roundStart', round: state.round });
  } else if (state.phase === PHASE.ROUND_OVER && state.phaseTick >= ROUND_OVER_TICKS) {
    state.round++;
    resetArena(state);
    setPhase(state, PHASE.COUNTDOWN);
    events.push({ type: 'arenaReset', round: state.round });
  }
  return events;
}

function setPhase(state, phase) {
  state.phase = phase;
  state.phaseTick = 0;
}

function spawnCharacter(owner) {
  const { x, y, facing } = ARENA.spawns[owner];
  return { owner, x, y, facing, cooldown: 0, moving: false, alive: true };
}

// Clears everything that belongs to one round. Scores and recordings survive.
function resetArena(state) {
  state.players = state.scores.map((_, owner) => spawnCharacter(owner));
  state.ghosts = [];
  state.recordings.forEach((list, owner) => {
    for (const { round } of list) state.ghosts.push({ ...spawnCharacter(owner), round });
  });
  state.ghosts.sort((a, b) => a.round - b.round || a.owner - b.owner);
  state.projectiles = [];
  state.nextProjectileId = 1;
  state.kills = [];
  for (const buffer of state.current) buffer.fill(0);
  state.recordedLength = state.scores.map(() => 0);
}

function stepPlaying(state, inputs, events) {
  const t = state.phaseTick;

  for (const player of state.players) {
    if (!player.alive) continue;
    const input = inputs[player.owner] & INPUT_MASK;
    state.current[player.owner][t] = input;
    state.recordedLength[player.owner] = t + 1;
    stepCharacter(state, player, input, null, events);
  }

  for (const ghost of state.ghosts) {
    if (!ghost.alive) continue;
    const recording = state.recordings[ghost.owner].find((r) => r.round === ghost.round);
    if (t < recording.length) stepCharacter(state, ghost, recording.inputs[t], ghost.round, events);
    // The recording stops where its player was eliminated; the ghost fades there.
    if (t + 1 >= recording.length && recording.length < ROUND_TICKS) ghost.alive = false;
  }

  const hits = stepProjectiles(state, events);
  for (const { victim, projectile } of hits) {
    const player = state.players[victim];
    player.alive = false;
    player.moving = false;
    state.scores[projectile.owner]++;
    state.kills.push({ tick: t, victim, by: projectile.owner, ghostRound: projectile.ghostRound });
    events.push({
      type: 'eliminated', victim, by: projectile.owner,
      ghostRound: projectile.ghostRound, x: player.x, y: player.y,
    });
  }

  state.phaseTick++;

  // A tie at or past the target, after a trade, decides nothing: play continues
  // until one player leads.
  const best = Math.max(...state.scores);
  const leaders = state.scores.filter((score) => score === best).length;
  if (best >= SCORE_TO_WIN && leaders === 1) {
    state.winner = state.scores.indexOf(best);
    setPhase(state, PHASE.MATCH_OVER);
    events.push({ type: 'matchOver', winner: state.winner });
  } else if (state.phaseTick >= ROUND_TICKS) {
    saveRecordings(state);
    setPhase(state, PHASE.ROUND_OVER);
    events.push({ type: 'roundOver', round: state.round });
  }
}

function stepCharacter(state, character, input, ghostRound, events) {
  const dx = ((input & INPUT.RIGHT) ? 1 : 0) - ((input & INPUT.LEFT) ? 1 : 0);
  const dy = ((input & INPUT.DOWN) ? 1 : 0) - ((input & INPUT.UP) ? 1 : 0);
  character.facing = aimOf(input);
  character.moving = dx !== 0 || dy !== 0;
  if (character.moving) {
    const speed = dx !== 0 && dy !== 0 ? PLAYER_SPEED_DIAGONAL : PLAYER_SPEED;
    moveX(character, dx * speed);
    moveY(character, dy * speed);
  }

  if (character.cooldown > 0) character.cooldown--;
  if ((input & INPUT.FIRE) && character.cooldown === 0) {
    character.cooldown = FIRE_COOLDOWN_TICKS;
    state.projectiles.push({
      id: state.nextProjectileId++,
      owner: character.owner,
      ghostRound, // null when fired by the active player
      x: character.x,
      y: character.y,
      facing: character.facing,
      age: 0,
    });
    events.push({
      type: 'fire', owner: character.owner, ghostRound,
      x: character.x, y: character.y, facing: character.facing,
    });
  }
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Each axis moves separately and stops flush against walls, which gives sliding.
function moveX(c, delta) {
  if (delta === 0) return;
  let x = clamp(c.x + delta, PLAYER_RADIUS, ARENA.width - PLAYER_RADIUS);
  for (const w of ARENA.walls) {
    if (c.y + PLAYER_RADIUS <= w.y0 || c.y - PLAYER_RADIUS >= w.y1) continue;
    if (x + PLAYER_RADIUS <= w.x0 || x - PLAYER_RADIUS >= w.x1) continue;
    x = delta > 0 ? w.x0 - PLAYER_RADIUS : w.x1 + PLAYER_RADIUS;
  }
  c.x = x;
}

function moveY(c, delta) {
  if (delta === 0) return;
  let y = clamp(c.y + delta, PLAYER_RADIUS, ARENA.height - PLAYER_RADIUS);
  for (const w of ARENA.walls) {
    if (c.x + PLAYER_RADIUS <= w.x0 || c.x - PLAYER_RADIUS >= w.x1) continue;
    if (y + PLAYER_RADIUS <= w.y0 || y - PLAYER_RADIUS >= w.y1) continue;
    y = delta > 0 ? w.y0 - PLAYER_RADIUS : w.y1 + PLAYER_RADIUS;
  }
  c.y = y;
}

function insideWall(x, y) {
  if (x <= 0 || y <= 0 || x >= ARENA.width || y >= ARENA.height) return true;
  return ARENA.walls.some((w) => x >= w.x0 && x <= w.x1 && y >= w.y0 && y <= w.y1);
}

/**
 * The active player that a projectile touches, or null. Its owner is never hit,
 * by their own shots or their ghosts', and ghosts are passed through. Between two
 * players it takes the nearer, then the lower seat.
 */
function findVictim(state, projectile, hits) {
  let victim = null;
  let nearest = HIT_DISTANCE_SQUARED + 1;
  for (const player of state.players) {
    if (player.owner === projectile.owner || !player.alive) continue;
    const distance = (player.x - projectile.x) ** 2 + (player.y - projectile.y) ** 2;
    if (distance >= nearest || hits.some((h) => h.victim === player.owner)) continue;
    victim = player.owner;
    nearest = distance;
  }
  return victim;
}

/** Moves projectiles and returns at most one hit per player. */
function stepProjectiles(state, events) {
  const hits = [];
  const spent = new Set();
  for (let sub = 0; sub < PROJECTILE_SUBSTEPS; sub++) {
    for (const p of state.projectiles) {
      if (spent.has(p)) continue;
      const [dx, dy] = SHOT_STEPS[p.facing];
      p.x += dx;
      p.y += dy;
      if (insideWall(p.x, p.y)) {
        spent.add(p);
        events.push({ type: 'wallHit', owner: p.owner, ghostRound: p.ghostRound, x: p.x, y: p.y });
        continue;
      }
      const victim = findVictim(state, p, hits);
      if (victim !== null) {
        spent.add(p);
        hits.push({ victim, projectile: p });
      }
    }
  }
  if (spent.size > 0) state.projectiles = state.projectiles.filter((p) => !spent.has(p));
  for (const p of state.projectiles) p.age++;
  return hits;
}

function saveRecordings(state) {
  state.recordings = state.recordings.map((list, owner) => [...list, {
    round: state.round,
    length: state.recordedLength[owner],
    inputs: state.current[owner].slice(),
  }].slice(-MAX_GHOSTS));
}

/** Independent copy, cheap enough to take many times per frame for rollback. */
export function cloneState(state) {
  return {
    ...state,
    scores: [...state.scores],
    players: state.players.map((p) => ({ ...p })),
    ghosts: state.ghosts.map((g) => ({ ...g })),
    projectiles: state.projectiles.map((p) => ({ ...p })),
    kills: [...state.kills],
    recordings: state.recordings.map((list) => [...list]),
    current: state.current.map((buffer) => buffer.slice()),
    recordedLength: [...state.recordedLength],
  };
}

/** JSON-safe form of the state. */
export function serializeState(state) {
  return {
    ...state,
    recordings: state.recordings.map((list) => list.map((r) => ({ ...r, inputs: [...r.inputs] }))),
    current: state.current.map((buffer) => [...buffer]),
  };
}

export function deserializeState(data) {
  return cloneState({
    ...data,
    recordings: data.recordings.map((list) => list.map((r) => ({ ...r, inputs: Uint16Array.from(r.inputs) }))),
    current: data.current.map((inputs) => Uint16Array.from(inputs)),
  });
}

/** 32-bit FNV-1a over the whole state. Equal states always hash equally. */
export function hashState(state) {
  const text = JSON.stringify([
    state.humans, state.tick, state.phase, state.phaseTick, state.round, state.scores, state.winner,
    state.players.map(characterKey), state.ghosts.map(characterKey),
    state.projectiles.map((p) => [p.id, p.owner, p.ghostRound, p.x, p.y, p.facing, p.age]),
    state.nextProjectileId, state.recordedLength,
    state.kills.map((k) => [k.tick, k.victim, k.by, k.ghostRound]),
    state.recordings.map((list) => list.map((r) => [r.round, r.length])),
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  const mix = (inputs) => {
    for (const input of inputs) hash = Math.imul(hash ^ input, 0x01000193);
  };
  for (const list of state.recordings) for (const r of list) mix(r.inputs);
  for (const buffer of state.current) mix(buffer);
  return hash >>> 0;
}

function characterKey(c) {
  return [c.owner, c.round ?? 0, c.x, c.y, c.facing, c.cooldown, c.moving, c.alive];
}
