import { SCALE } from './constants.js';
import { AIM_STEPS } from './input.js';

const rect = (x, y, w, h) => Object.freeze({
  x0: x * SCALE, y0: y * SCALE, x1: (x + w) * SCALE, y1: (y + h) * SCALE,
});

// The layout is unchanged by a 180 degree rotation, so neither side has an edge.
// Walls block the straight line between any two spawns.
// No wall may be thinner than PROJECTILE_STEP or PLAYER_SPEED.
export const ARENA = Object.freeze({
  width: 960 * SCALE,
  height: 600 * SCALE,
  walls: Object.freeze([
    rect(160, 230, 24, 140), // cover in front of player 1's spawn
    rect(776, 230, 24, 140), // cover in front of player 2's spawn
    rect(456, 250, 48, 100), // centre block
    rect(270, 130, 150, 24),
    rect(540, 446, 150, 24),
    rect(280, 390, 24, 110),
    rect(656, 100, 24, 110),
  ]),
  spawns: Object.freeze([
    Object.freeze({ x: 80 * SCALE, y: 300 * SCALE, facing: 0 }),
    Object.freeze({ x: 880 * SCALE, y: 300 * SCALE, facing: AIM_STEPS / 2 }),
    Object.freeze({ x: 480 * SCALE, y: 60 * SCALE, facing: AIM_STEPS / 4 }),
    Object.freeze({ x: 480 * SCALE, y: 540 * SCALE, facing: (AIM_STEPS * 3) / 4 }),
  ]),
});
