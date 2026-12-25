// AI players. A bot sees the same state as a person and answers with the same
// kind of input, so it is recorded, replayed as ghosts and eliminated like anyone
// else. It may use randomness: only its inputs reach the simulation's timeline.
import {
  AIM_STEPS, ARENA, INPUT, PHASE, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_SPEED_DIAGONAL,
  PROJECTILE_RADIUS, PROJECTILE_STEP, PROJECTILE_SUBSTEPS, SCALE, aimTowards, encodeInput,
  neutralInput, shotVelocity,
} from '../sim/index.js';
import { blocked, findWay } from './navigation.js';

const degrees = (value) => (value / 360) * AIM_STEPS;

// lookahead: ticks ahead that it sees shots coming. notice: share of those it sees. reaction: ticks an enemy must be
// in sight before it shoots. turn: aim movement per tick. error: worst aim error.
// lead: how much of the target's movement it aims ahead for. pause: longest extra
// wait between shots, in ticks.
const SKILLS = {
  easy: { lookahead: 0, notice: 0, reaction: 30, turn: degrees(3), error: degrees(11), lead: 0, pause: 50 },
  normal: { lookahead: 18, notice: 0.5, reaction: 16, turn: degrees(6), error: degrees(6), lead: 0.6, pause: 22 },
  hard: { lookahead: 28, notice: 0.8, reaction: 7, turn: degrees(12), error: degrees(2.5), lead: 1, pause: 6 },
};
export const LEVELS = Object.freeze(Object.keys(SKILLS));
export const DEFAULT_LEVEL = 'normal';

const SHOT_SPEED = PROJECTILE_STEP * PROJECTILE_SUBSTEPS;
const HIT_DISTANCE = PLAYER_RADIUS + PROJECTILE_RADIUS;
const ROAM = 240 * SCALE; // how far from its target a bot looks for its next position
const CLOSEST = 90 * SCALE;
const MOVES = [
  [0, 0], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
].map(([dx, dy]) => {
  const speed = dx && dy ? PLAYER_SPEED_DIAGONAL : PLAYER_SPEED;
  return {
    x: dx * speed,
    y: dy * speed,
    buttons: (dx > 0 ? INPUT.RIGHT : dx < 0 ? INPUT.LEFT : 0) | (dy > 0 ? INPUT.DOWN : dy < 0 ? INPUT.UP : 0),
  };
});

/** Whether a shot can fly from one point to the other. */
export function hasClearShot(from, to) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.ceil(distance / (8 * SCALE));
  for (let i = 1; i < steps; i++) {
    if (blocked(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, 0)) return false;
  }
  return true;
}

/** Shots that could reach `me` in time, each as its positions for the coming ticks. */
function threatPaths(state, me, ticks, notices) {
  const reach = (SHOT_SPEED + PLAYER_SPEED) * ticks + HIT_DISTANCE;
  return state.projectiles
    .filter((p) => p.owner !== me.owner && Math.hypot(p.x - me.x, p.y - me.y) < reach && notices(p))
    .map((p) => {
      const [dx, dy] = shotVelocity(p.facing);
      const path = [];
      for (let i = 1; i <= ticks; i++) {
        const [x, y] = [p.x + dx * i, p.y + dy * i];
        if (blocked(x, y, 0)) break;
        path.push([x, y]);
      }
      return path;
    });
}

/** Ticks until a hit if the bot keeps making this move, or `ticks` if none. */
function timeToHit(me, move, paths, ticks) {
  if (paths.length === 0) return ticks;
  let { x, y } = me;
  for (let i = 0; i < ticks; i++) {
    if (!blocked(x + move.x, y, PLAYER_RADIUS)) x += move.x;
    if (!blocked(x, y + move.y, PLAYER_RADIUS)) y += move.y;
    for (const path of paths) {
      if (i < path.length && Math.hypot(path[i][0] - x, path[i][1] - y) < HIT_DISTANCE + 2 * SCALE) return i;
    }
  }
  return ticks;
}

/**
 * Returns a function from (state, player index) to that player's next input.
 * @param options.random like Math.random; pass a seeded one for repeatable play
 */
export function createBot({ level = DEFAULT_LEVEL, random = Math.random } = {}) {
  const skill = SKILLS[level];
  const below = (n) => Math.floor(random() * n);
  let round = 0;
  let aim = 0; // kept as a fraction of a step, so that slow turns add up
  let goal = null;
  let way = null;
  let patience = 0;
  let error = 0;
  let wait = 0;
  let seenFor = 0;
  let last = null; // where the target was a tick ago
  let idleAim = 0;
  let noticed = new Map(); // shot id -> whether this bot sees it coming

  function notices({ id }) {
    if (!noticed.has(id)) noticed.set(id, random() < skill.notice);
    return noticed.get(id);
  }

  function chooseGoal(me, target) {
    // Somewhere near the target, if possible with a line of fire.
    let fallback = { x: me.x, y: me.y };
    const centre = target ?? me;
    for (let tries = 0; tries < 12; tries++) {
      const angle = random() * 2 * Math.PI;
      const distance = CLOSEST + random() * (ROAM - CLOSEST);
      const spot = { x: centre.x + Math.cos(angle) * distance, y: centre.y + Math.sin(angle) * distance };
      if (blocked(spot.x, spot.y, PLAYER_RADIUS)) continue;
      if (hasClearShot(spot, centre)) return spot;
      fallback = spot;
    }
    return fallback;
  }

  function chooseTarget(state, me) {
    const enemies = state.players
      .filter((p) => p.owner !== me.owner && p.alive)
      .map((player) => ({ player, distance: Math.hypot(player.x - me.x, player.y - me.y), visible: hasClearShot(me, player) }))
      .sort((a, b) => b.visible - a.visible || a.distance - b.distance);
    return enemies[0] ?? null;
  }

  return (state, index) => {
    if (state.phase !== PHASE.PLAYING) return neutralInput(index);
    const me = state.players[index];
    if (!me.alive) return encodeInput(0, me.facing);
    if (state.round !== round || state.phaseTick === 0) {
      round = state.round;
      aim = me.facing;
      goal = null;
      patience = 0;
      wait = below(skill.pause + 1);
      seenFor = 0;
      last = null;
      idleAim = me.facing;
      noticed = new Map();
    }

    const target = chooseTarget(state, me);
    seenFor = target?.visible ? seenFor + 1 : 0;

    // Aim at where the target will be when the shot arrives.
    let wanted = idleAim;
    if (target?.visible) {
      const { player, distance } = target;
      const moved = last?.owner === player.owner ? { x: player.x - last.x, y: player.y - last.y } : { x: 0, y: 0 };
      const flight = (distance / SHOT_SPEED) * skill.lead;
      wanted = aimTowards(player.x + moved.x * flight - me.x, player.y + moved.y * flight - me.y) + error;
    }
    last = target && { owner: target.player.owner, x: target.player.x, y: target.player.y };
    const off = ((wanted - aim + AIM_STEPS * 1.5) % AIM_STEPS) - AIM_STEPS / 2; // the short way round
    aim = (aim + Math.max(-skill.turn, Math.min(skill.turn, off)) + AIM_STEPS) % AIM_STEPS;

    // With nobody in sight it still fires now and then: the shots are recorded,
    // and next round its ghost will cover that lane.
    let buttons = 0;
    const onTarget = Math.abs(off) <= skill.turn;
    if (me.cooldown <= 1 && wait > 0) wait--;
    if (me.cooldown <= 1 && wait === 0 && onTarget && (target?.visible ? seenFor >= skill.reaction : random() < 0.03)) {
      buttons |= INPUT.FIRE;
      wait = below(skill.pause + 1);
      error = (random() * 2 - 1) * skill.error;
      const enemy = target?.player ?? me;
      idleAim = aimTowards(enemy.x - me.x, enemy.y - me.y) + below(degrees(60)) - degrees(30);
    }

    if (patience-- <= 0 || (goal && Math.hypot(goal.x - me.x, goal.y - me.y) < PLAYER_SPEED * 2)) {
      goal = chooseGoal(me, target?.player);
      way = findWay(goal);
      patience = 25 + below(60);
    }
    const next = way?.(me) ?? goal;
    const paths = skill.lookahead > 0 ? threatPaths(state, me, skill.lookahead, notices) : [];
    let best = MOVES[0];
    let bestScore = -Infinity;
    for (const move of MOVES) {
      const progress = Math.hypot(next.x - me.x, next.y - me.y) - Math.hypot(next.x - me.x - move.x, next.y - me.y - move.y);
      const score = timeToHit(me, move, paths, skill.lookahead) * 10 + progress / PLAYER_SPEED;
      if (score > bestScore) [best, bestScore] = [move, score];
    }
    return encodeInput(buttons | best.buttons, (Math.round(aim) + AIM_STEPS) % AIM_STEPS);
  };
}
