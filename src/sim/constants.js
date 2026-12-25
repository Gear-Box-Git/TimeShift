// All simulation quantities are integers. Positions and speeds are in
// sub-units (SCALE per pixel), so every machine computes identical results.
export const SCALE = 256;
export const TICK_RATE = 60;
export const TICK_MS = 1000 / TICK_RATE;

export const ROUND_TICKS = 10 * TICK_RATE;
export const COUNTDOWN_TICKS = 2 * TICK_RATE;
export const ROUND_OVER_TICKS = 45;

export const MAX_GHOSTS = 4;
export const SCORE_TO_WIN = 5;

export const PLAYER_RADIUS = 14 * SCALE;
export const PLAYER_SPEED = 4 * SCALE; // 240 px/s
export const PLAYER_SPEED_DIAGONAL = 724; // PLAYER_SPEED / sqrt(2)

export const PROJECTILE_RADIUS = 5 * SCALE;
// Projectiles advance in sub-steps shorter than any wall or player is thick.
export const PROJECTILE_SUBSTEPS = 3;
export const PROJECTILE_STEP = 768; // 9 px per tick, 540 px/s
export const PROJECTILE_STEP_DIAGONAL = 543;
export const FIRE_COOLDOWN_TICKS = 24;

// One input frame is one byte.
export const INPUT = Object.freeze({
  UP: 1,
  DOWN: 2,
  LEFT: 4,
  RIGHT: 8,
  FIRE: 16,
  LOCK: 32, // keep the current aim while moving
});
export const INPUT_MASK = 63;

export const PHASE = Object.freeze({
  COUNTDOWN: 'countdown',
  PLAYING: 'playing',
  ROUND_OVER: 'roundOver',
  MATCH_OVER: 'matchOver',
});

// Facing is an index into this table: 0 = right, then clockwise on screen.
export const DIRECTIONS = Object.freeze([
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
].map(Object.freeze));
