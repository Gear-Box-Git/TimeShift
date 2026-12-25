import test from 'node:test';
import assert from 'node:assert/strict';
import { createBot, LEVELS } from '../src/ai/bot.js';
import { blocked, findWay } from '../src/ai/navigation.js';
import { createSoloSession } from '../src/client/solo-session.js';
import {
  ARENA, INPUT_MASK, PHASE, PLAYER_RADIUS, PLAYER_SPEED, SCALE, TICK_MS, createMatch, step,
} from '../src/sim/index.js';
import { createRandom } from './sim-helpers.js';

function playMatch(levels, seed) {
  const state = createMatch({ humans: 0, bots: levels.length });
  const bots = levels.map((level, i) => {
    const rand = createRandom(seed * 10 + i);
    return createBot({ level, random: () => rand(2 ** 30) / 2 ** 30 });
  });
  while (state.phase !== PHASE.MATCH_OVER && state.round <= 30) {
    const inputs = bots.map((bot, i) => bot(state, i));
    for (const input of inputs) assert.ok(Number.isInteger(input) && input >= 0 && input <= INPUT_MASK, `${input}`);
    step(state, inputs);
  }
  return state;
}

test('AI matches of every size and level finish', () => {
  for (const level of LEVELS) {
    for (const count of [2, 3, 4]) {
      const { winner, round } = playMatch(Array(count).fill(level), count);
      assert.notEqual(winner, null, `${count} ${level} players, round ${round}`);
    }
  }
});

test('a higher level wins most matches', () => {
  for (const [weaker, stronger] of [['easy', 'normal'], ['normal', 'hard']]) {
    const wins = [0, 0];
    for (let seed = 0; seed < 12; seed++) wins[playMatch([weaker, stronger], seed).winner]++;
    assert.ok(wins[1] >= 8, `${stronger} against ${weaker}: ${wins}`);
  }
});

test('the way from every spawn reaches any open point', () => {
  const rand = createRandom(3);
  for (let i = 0; i < 40; i++) {
    let goal;
    do goal = { x: rand(ARENA.width), y: rand(ARENA.height) }; while (blocked(goal.x, goal.y, PLAYER_RADIUS + 10 * SCALE));
    const way = findWay(goal);
    for (const spawn of ARENA.spawns) {
      let at = { x: spawn.x, y: spawn.y };
      let steps = 0;
      while (Math.hypot(goal.x - at.x, goal.y - at.y) > 1 && steps++ < 1000) {
        const next = way(at);
        const distance = Math.hypot(next.x - at.x, next.y - at.y);
        const t = Math.min(1, PLAYER_SPEED / distance);
        at = { x: at.x + (next.x - at.x) * t, y: at.y + (next.y - at.y) * t };
        assert.ok(!blocked(at.x, at.y, PLAYER_RADIUS - 6 * SCALE), 'walks through a wall');
      }
      assert.ok(steps < 1000, `stuck on the way to ${goal.x / SCALE}, ${goal.y / SCALE}`);
    }
  }
});

test('a solo match runs at 60 ticks a second, pauses, and restarts with a new setup', () => {
  const session = createSoloSession({ bots: 1, level: 'easy' });
  let now = 0;
  const run = (ms, frameMs = 7) => { for (const end = now + ms; now < end;) session.update(now += frameMs, 0); };
  session.update(now, 0);
  run(2000);
  const { tick } = session.view().state;
  assert.ok(Math.abs(tick - 2000 / TICK_MS) <= 1, `${tick}`);
  session.setPaused(true);
  run(5000);
  assert.equal(session.view().state.tick, tick);
  session.setPaused(false);
  session.configure({ bots: 3, level: 'hard' });
  assert.equal(session.view().state.players.length, 2, 'not in the middle of a match');
  while (session.view().state.phase !== PHASE.MATCH_OVER) {
    run(1000);
    assert.ok(session.view().state.round < 30);
  }
  assert.equal(session.view().state.winner, 1, 'the AI beats a player who never moves');
  session.rematch();
  assert.equal(session.view().state.players.length, 4);
  assert.equal(session.view().state.humans, 1);
});
