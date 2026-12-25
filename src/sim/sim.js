// Deterministic match simulation. No clocks, randomness, floats or I/O: the next
// state depends only on the current state and the two input bytes.
//
// Order of work within a playing tick:
//   1. Active players move and fire (player 0, then player 1).
//   2. Ghosts move and fire, from their recordings (oldest round first).
//   3. Projectiles advance in sub-steps, in spawn order. In each sub-step a wall
//      hit is resolved before a player hit, so cover always wins.
//   4. Eliminations are applied together, so two players can trade.
//
// Characters collide only with walls, never with each other. A character's path
// and shots therefore depend on nothing but its own inputs, which is what makes
// a ghost repeat its original round exactly whatever else is happening.
import {
  COUNTDOWN_TICKS, DIRECTIONS, FIRE_COOLDOWN_TICKS, INPUT, INPUT_MASK, MAX_GHOSTS,
  PHASE, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_SPEED_DIAGONAL, PROJECTILE_RADIUS,
  PROJECTILE_STEP, PROJECTILE_STEP_DIAGONAL, PROJECTILE_SUBSTEPS, ROUND_OVER_TICKS,
  ROUND_TICKS, SCORE_TO_WIN,
} from './constants.js';
import { ARENA } from './arena.js';

const HIT_DISTANCE_SQUARED = (PLAYER_RADIUS + PROJECTILE_RADIUS) ** 2;

export function createMatch() {
  const state = {
    tick: 0, // ticks since the match began, across all phases
    phase: PHASE.COUNTDOWN,
    phaseTick: 0, // ticks since the phase began; the round clock while playing
    round: 1,
    scores: [0, 0],
    winner: null,
    players: [],
    ghosts: [],
    projectiles: [],
    nextProjectileId: 1,
    kills: [], // this round's eliminations: { tick, victim, ghostRound }
    // Finished rounds per player, oldest first: { round, length, inputs }.
    // Never mutated once added, so clones share them.
    recordings: [[], []],
    // This round's inputs so far. recordedLength stops growing at elimination.
    current: [new Uint8Array(ROUND_TICKS), new Uint8Array(ROUND_TICKS)],
    recordedLength: [0, 0],
  };
  resetArena(state);
  return state;
}

/**
 * Advances the match by one tick, mutating `state`.
 * @param inputs [player0Byte, player1Byte]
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
  state.players = [spawnCharacter(0), spawnCharacter(1)];
  state.ghosts = [];
  for (let owner = 0; owner < 2; owner++) {
    for (const { round } of state.recordings[owner]) {
      state.ghosts.push({ ...spawnCharacter(owner), round });
    }
  }
  state.ghosts.sort((a, b) => a.round - b.round || a.owner - b.owner);
  state.projectiles = [];
  state.nextProjectileId = 1;
  state.kills = [];
  for (const buffer of state.current) buffer.fill(0);
  state.recordedLength = [0, 0];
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
    state.kills.push({ tick: t, victim, ghostRound: projectile.ghostRound });
    events.push({
      type: 'eliminated', victim, by: projectile.owner,
      ghostRound: projectile.ghostRound, x: player.x, y: player.y,
    });
  }

  state.phaseTick++;

  // A trade that takes both players past the target on the same tick decides
  // nothing: play continues until someone leads.
  const [a, b] = state.scores;
  if (Math.max(a, b) >= SCORE_TO_WIN && a !== b) {
    state.winner = a > b ? 0 : 1;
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
  character.moving = dx !== 0 || dy !== 0;
  if (character.moving) {
    if (!(input & INPUT.LOCK)) {
      character.facing = DIRECTIONS.findIndex(([x, y]) => x === dx && y === dy);
    }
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

/** Moves projectiles and returns at most one hit per player. */
function stepProjectiles(state, events) {
  const hits = [];
  const spent = new Set();
  for (let sub = 0; sub < PROJECTILE_SUBSTEPS; sub++) {
    for (const p of state.projectiles) {
      if (spent.has(p)) continue;
      const [dx, dy] = DIRECTIONS[p.facing];
      const speed = dx !== 0 && dy !== 0 ? PROJECTILE_STEP_DIAGONAL : PROJECTILE_STEP;
      p.x += dx * speed;
      p.y += dy * speed;
      if (insideWall(p.x, p.y)) {
        spent.add(p);
        events.push({ type: 'wallHit', owner: p.owner, ghostRound: p.ghostRound, x: p.x, y: p.y });
        continue;
      }
      // Only the opposing active player can be hit: a player's own shots, their
      // ghosts' shots and all ghosts are passed through.
      const victim = 1 - p.owner;
      const target = state.players[victim];
      if (!target.alive || hits.some((h) => h.victim === victim)) continue;
      if ((target.x - p.x) ** 2 + (target.y - p.y) ** 2 <= HIT_DISTANCE_SQUARED) {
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
  for (let owner = 0; owner < 2; owner++) {
    state.recordings[owner] = [...state.recordings[owner], {
      round: state.round,
      length: state.recordedLength[owner],
      inputs: state.current[owner].slice(),
    }].slice(-MAX_GHOSTS);
  }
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
    recordings: data.recordings.map((list) => list.map((r) => ({ ...r, inputs: Uint8Array.from(r.inputs) }))),
    current: data.current.map((bytes) => Uint8Array.from(bytes)),
  });
}

/** 32-bit FNV-1a over the whole state. Equal states always hash equally. */
export function hashState(state) {
  const text = JSON.stringify([
    state.tick, state.phase, state.phaseTick, state.round, state.scores, state.winner,
    state.players.map(characterKey), state.ghosts.map(characterKey),
    state.projectiles.map((p) => [p.id, p.owner, p.ghostRound, p.x, p.y, p.facing, p.age]),
    state.nextProjectileId, state.recordedLength,
    state.kills.map((k) => [k.tick, k.victim, k.ghostRound]),
    state.recordings.map((list) => list.map((r) => [r.round, r.length])),
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  const mixBytes = (bytes) => {
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  };
  for (const list of state.recordings) for (const r of list) mixBytes(r.inputs);
  for (const buffer of state.current) mixBytes(buffer);
  return hash >>> 0;
}

function characterKey(c) {
  return [c.owner, c.round ?? 0, c.x, c.y, c.facing, c.cooldown, c.moving, c.alive];
}
