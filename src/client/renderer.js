// Draws a session view on a canvas. The arena is 960x600 logical pixels, scaled
// to whatever size the canvas has on screen.
//
// Everything that matters to play is drawn from the state alone, so it stays
// right when the LAN session rolls back. Only decoration comes from events.
import {
  ARENA, COUNTDOWN_TICKS, PHASE, PLAYER_RADIUS, PLAYER_SPEED, PROJECTILE_STEP,
  PROJECTILE_SUBSTEPS, SCALE, aimAngle, shotVelocity,
} from '../sim/index.js';
import { countdownNumber, roundTick } from './clock.js';
import { COLORS, playerName } from './players.js';

export const ARENA_WIDTH = ARENA.width / SCALE;
export const ARENA_HEIGHT = ARENA.height / SCALE;

const FLOOR = '#17191b';
const FLOOR_MARK = '#2a2e31';
const WALL = '#596067';
const WALL_EDGE = '#8b949c';
const TEXT = '#f3f1ea';
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';

const RADIUS = PLAYER_RADIUS / SCALE;
const SHOT_SPEED = (PROJECTILE_STEP * PROJECTILE_SUBSTEPS) / SCALE; // px per tick
const TRAIL_LENGTH = 54;
const GHOST_FADE_TICKS = 24;
const GO_TICKS = 30;
const SCORE_CAPTION_TICKS = 100;
// A bigger move than this in one tick is a correction or a respawn, not motion.
const MAX_STEP = PLAYER_SPEED * 2;
const MAX_SHOT_STEP = PROJECTILE_STEP * PROJECTILE_SUBSTEPS * 1.5;
const EFFECT_MS = { fire: 90, wallHit: 260, eliminated: 700 };
const SHAKE_MS = 260;
const CAPTION_X = ARENA_WIDTH / 2;

const TRIANGLE = [[0, -1.2], [1.15, 0.85], [-1.15, 0.85]];
const DIAMOND = [[0, -1.25], [1.25, 0], [0, 1.25], [-1.25, 0]];

/** Outline of a player's shape, centred on the origin. */
function shapePath(ctx, owner, size) {
  ctx.beginPath();
  if (owner === 0) {
    ctx.arc(0, 0, size, 0, Math.PI * 2);
  } else if (owner === 1) {
    ctx.rect(-size * 0.9, -size * 0.9, size * 1.8, size * 1.8);
  } else {
    const corners = owner === 2 ? TRIANGLE : DIAMOND;
    for (const [x, y] of corners) ctx.lineTo(x * size, y * size);
    ctx.closePath();
  }
}

/**
 * @param options.captions draw round captions and name tags (off for the menu demo)
 */
export function createRenderer(canvas, { captions = true } = {}) {
  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const backdrop = document.createElement('canvas');
  let effects = [];
  let spawnMarks = 0; // how many players the backdrop has marks for
  let shakeStart = -Infinity;

  /** Sets the size on screen in CSS pixels; the bitmap follows the pixel ratio. */
  function resize(cssWidth) {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(cssWidth * ratio));
    const height = Math.max(1, Math.round((width * ARENA_HEIGHT) / ARENA_WIDTH));
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = `${width / ratio}px`;
    canvas.style.height = `${height / ratio}px`;
    drawBackdrop();
  }

  function drawBackdrop() {
    backdrop.width = canvas.width;
    backdrop.height = canvas.height;
    const g = backdrop.getContext('2d');
    g.scale(backdrop.width / ARENA_WIDTH, backdrop.height / ARENA_HEIGHT);
    g.fillStyle = FLOOR;
    g.fillRect(0, 0, ARENA_WIDTH, ARENA_HEIGHT);
    g.fillStyle = FLOOR_MARK;
    for (let x = 60; x < ARENA_WIDTH; x += 60) {
      for (let y = 60; y < ARENA_HEIGHT; y += 60) g.fillRect(x - 1, y - 1, 2, 2);
    }

    ARENA.spawns.slice(0, spawnMarks).forEach((spawn, owner) => {
      g.save();
      g.translate(spawn.x / SCALE, spawn.y / SCALE);
      g.strokeStyle = COLORS[owner];
      g.lineWidth = 2;
      g.globalAlpha = 0.4;
      shapePath(g, owner, 27);
      g.stroke();
      g.globalAlpha = 0.07;
      g.fillStyle = COLORS[owner];
      g.fill();
      g.restore();
    });

    for (const { x0, y0, x1, y1 } of ARENA.walls) {
      const [x, y, w, h] = [x0, y0, x1 - x0, y1 - y0].map((v) => v / SCALE);
      g.fillStyle = 'rgba(0, 0, 0, 0.4)';
      g.fillRect(x, y + h, w, 5);
      g.fillStyle = WALL;
      g.fillRect(x, y, w, h);
      g.fillStyle = WALL_EDGE;
      g.fillRect(x, y, w, 3);
    }
  }

  function text(string, x, y, size, { weight = 700, color = TEXT, alpha = 1 } = {}) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // A floor-coloured halo keeps text readable over shots and walls.
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(3, size / 10);
    ctx.strokeStyle = FLOOR;
    ctx.strokeText(string, x, y);
    ctx.fillStyle = color;
    ctx.fillText(string, x, y);
    ctx.restore();
  }

  function nose(facing, base, tip, halfWidth) {
    ctx.save();
    ctx.rotate(aimAngle(facing));
    ctx.beginPath();
    ctx.moveTo(tip, 0);
    ctx.lineTo(base, -halfWidth);
    ctx.lineTo(base, halfWidth);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawPlayer(player, { x, y }) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = COLORS[player.owner];
    ctx.strokeStyle = COLORS[player.owner];
    if (player.alive) {
      shapePath(ctx, player.owner, RADIUS);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = TEXT;
      ctx.stroke();
      ctx.fillStyle = TEXT;
      nose(player.facing, RADIUS + 3, RADIUS + 13, 7);
      ctx.fillStyle = FLOOR;
      nose(player.facing, -4, 8, 6);
    } else {
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 2;
      shapePath(ctx, player.owner, RADIUS);
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-6, -6);
      ctx.lineTo(6, 6);
      ctx.moveTo(6, -6);
      ctx.lineTo(-6, 6);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawTag(player, { x, y }, label) {
    const above = y > 48;
    text(label, x, above ? y - 36 : y + 37, 13, { color: COLORS[player.owner], alpha: player.alive ? 1 : 0.6 });
  }

  // 1 while the recording runs, then down to 0 once it has stopped.
  function ghostOpacity(state, ghost, now) {
    if (ghost.alive) return 1;
    const length = state.recordings[ghost.owner].find((r) => r.round === ghost.round)?.length ?? 0;
    return Math.max(0, 1 - (now - length) / GHOST_FADE_TICKS);
  }

  function drawGhost(ghost, { x, y }, opacity, showNumber) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = COLORS[ghost.owner];
    ctx.strokeStyle = COLORS[ghost.owner];
    shapePath(ctx, ghost.owner, RADIUS);
    ctx.globalAlpha = opacity * 0.16;
    ctx.fill();
    ctx.globalAlpha = opacity * 0.6;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    nose(ghost.facing, RADIUS + 3, RADIUS + 11, 5);
    ctx.restore();
    if (showNumber) text(String(ghost.round), x, y + 1, 15, { color: COLORS[ghost.owner], alpha: opacity * 0.95 });
  }

  function drawShot(shot, { x, y }, opacity) {
    const live = shot.ghostRound === null;
    const length = Math.min(shot.age * SHOT_SPEED, live ? TRAIL_LENGTH : TRAIL_LENGTH * 0.65);
    const color = COLORS[shot.owner];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(aimAngle(shot.facing));
    if (length > 0) {
      const gradient = ctx.createLinearGradient(-length, 0, 0, 0);
      gradient.addColorStop(0, `${color}00`);
      gradient.addColorStop(1, color);
      ctx.globalAlpha = opacity * (live ? 0.85 : 0.45);
      ctx.strokeStyle = gradient;
      ctx.lineWidth = live ? 6 : 3;
      ctx.beginPath();
      ctx.moveTo(-length, 0);
      ctx.lineTo(0, 0);
      ctx.stroke();
    }
    shapePath(ctx, shot.owner, live ? 6 : 5);
    ctx.globalAlpha = opacity * (live ? 1 : 0.8);
    ctx.fillStyle = live ? TEXT : FLOOR;
    ctx.strokeStyle = color;
    ctx.lineWidth = live ? 3 : 2.5;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function addEvents(events, nowMs) {
    for (const event of events) {
      if (event.type === 'arenaReset') effects = [];
      if (!Object.hasOwn(EFFECT_MS, event.type)) continue;
      const shards = event.type === 'eliminated' ? 18 : event.type === 'wallHit' ? 5 : 0;
      effects.push({
        event,
        start: nowMs,
        x: event.x / SCALE,
        y: event.y / SCALE,
        shards: Array.from({ length: reducedMotion.matches ? 0 : shards }, () => ({
          angle: Math.random() * Math.PI * 2,
          reach: 0.4 + Math.random() * 0.6,
        })),
      });
      if (event.type === 'eliminated' && captions) shakeStart = nowMs;
    }
  }

  function drawEffect({ event, x, y, shards }, progress) {
    const fade = 1 - progress;
    const out = 1 - fade ** 3; // fast, then settling
    const dim = 'ghostRound' in event && event.ghostRound !== null ? 0.5 : 1;
    ctx.save();
    ctx.translate(x, y);
    ctx.lineCap = 'round';
    if (event.type === 'fire') {
      ctx.globalAlpha = fade * dim;
      ctx.fillStyle = COLORS[event.owner];
      nose(event.facing, RADIUS, RADIUS + 22, 9);
    } else if (event.type === 'wallHit') {
      ctx.globalAlpha = fade * dim;
      ctx.strokeStyle = COLORS[event.owner];
      ctx.lineWidth = 2;
      if (shards.length === 0) {
        ctx.beginPath();
        ctx.arc(0, 0, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
      drawShards(shards, 20 * out, 5);
    } else {
      ctx.globalAlpha = fade;
      ctx.strokeStyle = COLORS[event.victim];
      ctx.lineWidth = 1 + 5 * fade;
      ctx.beginPath();
      ctx.arc(0, 0, reducedMotion.matches ? 34 : 14 + 62 * out, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 4;
      drawShards(shards, 88 * out, 12 * fade);
    }
    ctx.restore();
  }

  function drawShards(shards, distance, length) {
    for (const { angle, reach } of shards) {
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const inner = distance * reach;
      ctx.beginPath();
      ctx.moveTo(cos * inner, sin * inner);
      ctx.lineTo(cos * (inner + length), sin * (inner + length));
      ctx.stroke();
    }
  }

  function drawCaptions(state, label, you) {
    const number = countdownNumber(state);
    if (number !== null) {
      const third = COUNTDOWN_TICKS / 3;
      const pulse = reducedMotion.matches ? 1 : 1 + 0.22 * Math.max(0, 1 - (state.phaseTick % third) / 8);
      text(`Round ${state.round}`, CAPTION_X, 62, 26);
      text(String(number), CAPTION_X, 158, 128 * pulse, { weight: 800 });
    } else if (state.phase === PHASE.PLAYING && state.phaseTick < GO_TICKS) {
      text('Go', CAPTION_X, 158, 96, { weight: 800, alpha: 1 - state.phaseTick / GO_TICKS });
    } else if (state.phase === PHASE.ROUND_OVER) {
      text(`Round ${state.round} recorded`, CAPTION_X, 62, 26);
    } else {
      state.kills.filter(({ tick }) => roundTick(state) - tick < SCORE_CAPTION_TICKS)
        .forEach(({ victim, by, ghostRound }, line) => {
          const how = ghostRound === null ? '' : ` with ghost ${ghostRound}`;
          text(`${label(by)} eliminated ${victim === you ? 'you' : label(victim)}${how}`, CAPTION_X, 62 + line * 32, 24, { color: COLORS[by] });
        });
    }
  }

  function render(view, nowMs) {
    const { state, previous, alpha } = view;
    if (state && state.players.length !== spawnMarks) {
      spawnMarks = state.players.length;
      drawBackdrop();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = FLOOR;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const shake = 1 - (nowMs - shakeStart) / SHAKE_MS;
    if (shake > 0 && !reducedMotion.matches) {
      const reach = 5 * shake * (canvas.width / ARENA_WIDTH);
      ctx.translate(Math.sin(nowMs * 0.09) * reach, Math.cos(nowMs * 0.071) * reach);
    }
    ctx.drawImage(backdrop, 0, 0);
    ctx.scale(canvas.width / ARENA_WIDTH, canvas.height / ARENA_HEIGHT);
    if (!state) return;

    // Never glide between two rounds or two matches.
    const before = previous && previous !== state && previous.round === state.round
      && previous.tick <= state.tick ? previous : null;
    const place = (item, old, maxStep = MAX_STEP) => {
      const smooth = old && Math.abs(item.x - old.x) <= maxStep && Math.abs(item.y - old.y) <= maxStep;
      const t = smooth ? alpha : 1;
      const from = smooth ? old : item;
      return { x: (from.x + (item.x - from.x) * t) / SCALE, y: (from.y + (item.y - from.y) * t) / SCALE };
    };

    const players = state.players.map((player, i) => ({ player, at: place(player, before?.players[i]) }));
    const now = roundTick(state);
    const ghosts = state.ghosts
      .map((ghost) => ({
        ghost,
        at: place(ghost, before?.ghosts.find((g) => g.owner === ghost.owner && g.round === ghost.round)),
        opacity: ghostOpacity(state, ghost, now),
      }))
      .filter(({ opacity }) => opacity > 0);

    players.filter(({ player }) => !player.alive).forEach(({ player, at }) => drawPlayer(player, at));

    ghosts.forEach(({ ghost, at, opacity }, i) => {
      // Where characters overlap, only the topmost one keeps its number.
      const covers = (other) => Math.hypot(other.x - at.x, other.y - at.y) < 13;
      const covered = ghosts.slice(i + 1).some((other) => covers(other.at))
        || players.some((other) => other.player.alive && covers(other.at));
      drawGhost(ghost, at, opacity, !covered);
    });

    const shotOpacity = state.phase === PHASE.ROUND_OVER ? Math.max(0, 1 - state.phaseTick / 15) : 1;
    const shots = state.projectiles.map((shot) => {
      let old = before?.projectiles.find((p) => p.id === shot.id && p.owner === shot.owner && p.facing === shot.facing);
      if (!old && before && shot.age === 1) {
        // Fired this tick: it came from its shooter, one tick of flight back.
        const [dx, dy] = shotVelocity(shot.facing);
        old = { x: shot.x - dx, y: shot.y - dy };
      }
      return { shot, at: place(shot, old, MAX_SHOT_STEP) };
    });
    shots.filter(({ shot }) => shot.ghostRound !== null).forEach(({ shot, at }) => drawShot(shot, at, shotOpacity));
    players.filter(({ player }) => player.alive).forEach(({ player, at }) => drawPlayer(player, at));
    shots.filter(({ shot }) => shot.ghostRound === null).forEach(({ shot, at }) => drawShot(shot, at, shotOpacity));

    effects = effects.filter(({ event, start }) => nowMs - start < EFFECT_MS[event.type]);
    for (const effect of effects) {
      drawEffect(effect, Math.max(0, (nowMs - effect.start) / EFFECT_MS[effect.event.type]));
    }

    if (!captions) return;
    const label = (owner) => playerName(owner, view);
    for (const { player, at } of players) drawTag(player, at, label(player.owner));
    drawCaptions(state, label, view.you);
  }

  /** Where a point of the page lies in the arena, in simulation units. */
  function toArena({ x, y }) {
    const box = canvas.getBoundingClientRect();
    return { x: ((x - box.left) / box.width) * ARENA.width, y: ((y - box.top) / box.height) * ARENA.height };
  }

  /** Forgets running effects, for a new match. */
  function reset() {
    effects = [];
    shakeStart = -Infinity;
  }

  return { resize, addEvents, render, reset, toArena };
}
