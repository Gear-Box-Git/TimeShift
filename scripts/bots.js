// Simple seeded players, used to fuzz the simulation and to judge its balance.
import {
  ARENA, DIRECTIONS, INPUT, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_SPEED_DIAGONAL,
  PROJECTILE_RADIUS, PROJECTILE_STEP, PROJECTILE_STEP_DIAGONAL, PROJECTILE_SUBSTEPS, SCALE,
} from '../src/sim/index.js';

/** Seeded generator: rand(n) is an integer from 0 to n - 1. */
export function createRandom(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** Holds a random byte for a random time. Reaches odd states a sensible player would not. */
export function createMasher(rand) {
  let byte = 0;
  let left = 0;
  return () => {
    if (left-- <= 0) {
      byte = rand(256);
      left = rand(40);
    }
    return byte;
  };
}

const hitDistance = PLAYER_RADIUS + PROJECTILE_RADIUS;
const pad = PLAYER_RADIUS;
const isDiagonal = (d) => d % 2 === 1;
const directionInput = (d) => {
  const [dx, dy] = DIRECTIONS[d];
  return (dx > 0 ? INPUT.RIGHT : dx < 0 ? INPUT.LEFT : 0) | (dy > 0 ? INPUT.DOWN : dy < 0 ? INPUT.UP : 0);
};

/** True when a circle of radius `margin` at (x, y) touches a wall or the arena edge. */
export function blocked(x, y, margin) {
  if (x < margin || y < margin || x > ARENA.width - margin || y > ARENA.height - margin) return true;
  return ARENA.walls.some((w) => x + margin > w.x0 && x - margin < w.x1 && y + margin > w.y0 && y - margin < w.y1);
}

/** Paths of the shots that could hit `owner`, as [x, y] per tick from now, until a wall stops them. */
function threatPaths(state, owner, ticks) {
  return state.projectiles.filter((p) => p.owner !== owner).map((p) => {
    const [dx, dy] = DIRECTIONS[p.facing];
    const speed = (isDiagonal(p.facing) ? PROJECTILE_STEP_DIAGONAL : PROJECTILE_STEP) * PROJECTILE_SUBSTEPS;
    const path = [];
    for (let i = 1; i <= ticks; i++) {
      const x = p.x + dx * speed * i;
      const y = p.y + dy * speed * i;
      if (blocked(x, y, 0)) break;
      path.push([x, y]);
    }
    return path;
  });
}

/** Ticks until a hit if the player holds direction d (null stands still), or `ticks` if none. */
function timeToHit(me, d, paths, ticks) {
  if (paths.length === 0) return ticks;
  let { x, y } = me;
  const [dx, dy] = d === null ? [0, 0] : DIRECTIONS[d];
  const speed = d !== null && isDiagonal(d) ? PLAYER_SPEED_DIAGONAL : PLAYER_SPEED;
  for (let i = 0; i < ticks; i++) {
    if (!blocked(x + dx * speed, y, pad)) x += dx * speed;
    if (!blocked(x, y + dy * speed, pad)) y += dy * speed;
    for (const path of paths) {
      if (i < path.length && Math.hypot(path[i][0] - x, path[i][1] - y) < hitDistance + 2 * SCALE) return i;
    }
  }
  return ticks;
}

/** Direction in which a shot from `from` would reach `to` unobstructed, or null. */
function clearShot(from, to) {
  for (let d = 0; d < 8; d++) {
    const [dx, dy] = DIRECTIONS[d];
    const length = Math.hypot(dx, dy);
    const along = ((to.x - from.x) * dx + (to.y - from.y) * dy) / length;
    const across = Math.abs((to.x - from.x) * dy - (to.y - from.y) * dx) / length;
    if (along <= 0 || across > hitDistance - 2 * SCALE) continue;
    let clear = true;
    for (let s = 0; s < along && clear; s += 8 * SCALE) {
      clear = !blocked(from.x + (dx * s) / length, from.y + (dy * s) / length, 0);
    }
    if (clear) return d;
  }
  return null;
}

/**
 * Wanders between open points, shoots when lined up with the enemy, and
 * sidesteps shots it can see coming unless `dodges` is false.
 */
export function createDuelist(rand, { dodges = true } = {}) {
  let goal = null;
  let patience = 0;
  return (state, owner) => {
    const me = state.players[owner];
    const enemy = state.players[1 - owner];
    if (patience-- <= 0) {
      do goal = { x: rand(ARENA.width), y: rand(ARENA.height) }; while (blocked(goal.x, goal.y, pad));
      patience = 20 + rand(60);
    }
    const aim = enemy.alive ? clearShot(me, enemy) : null;
    const wantsShot = me.cooldown <= 1 && (aim !== null || rand(40) === 0);

    const lookahead = 28;
    const paths = dodges ? threatPaths(state, owner, lookahead) : [];
    let best = null;
    let bestScore = -Infinity;
    for (const d of [null, 0, 1, 2, 3, 4, 5, 6, 7]) {
      const [dx, dy] = d === null ? [0, 0] : DIRECTIONS[d];
      const towards = ((goal.x - me.x) * dx + (goal.y - me.y) * dy) / (Math.hypot(dx, dy) || 1) / ARENA.width;
      let score = timeToHit(me, d, paths, lookahead) * 10 + towards;
      if (wantsShot && d === aim) score += 5;
      if (score > bestScore) [best, bestScore] = [d, score];
    }
    let input = best === null ? 0 : directionInput(best);
    if (wantsShot && (aim === null || best === aim || me.facing === aim)) {
      input |= INPUT.FIRE;
      if (aim !== null && best !== aim) input |= INPUT.LOCK;
    }
    return input;
  };
}
