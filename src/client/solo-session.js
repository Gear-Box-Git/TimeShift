// One person against AI: the simulation runs right here at a fixed 60 Hz.
import { createBot } from '../ai/bot.js';
import { PHASE, TICK_MS, cloneState, createMatch, step } from '../sim/index.js';

// After a stall (hidden tab, slow frame) skip the lost time instead of racing through it.
const MAX_CATCH_UP_MS = 100;
// Absorbs floating point error so that 60 frames of 1000/60 ms make 60 ticks.
const EPSILON_MS = 1e-6;

export function createSoloSession({ bots, level }) {
  let setup = { bots, level };
  let players; // the AI ones
  let state;
  let previous;
  let events = [];
  let lastMs = null;
  let accumulator = 0;
  let paused = false;

  function start() {
    state = createMatch({ humans: 1, bots: setup.bots });
    previous = state;
    players = Array.from({ length: setup.bots }, () => createBot({ level: setup.level }));
    events = [];
    accumulator = 0;
  }
  start();

  return {
    update(nowMs, input) {
      const elapsed = lastMs === null ? 0 : nowMs - lastMs;
      lastMs = nowMs;
      if (paused) return;
      accumulator += Math.max(0, Math.min(MAX_CATCH_UP_MS, elapsed));
      while (accumulator >= TICK_MS - EPSILON_MS) {
        accumulator -= TICK_MS;
        if (state.phase === PHASE.MATCH_OVER) {
          previous = state;
          continue;
        }
        previous = cloneState(state);
        const inputs = [input, ...players.map((bot, i) => bot(state, i + 1))];
        for (const event of step(state, inputs)) events.push(event);
      }
    },

    view() {
      return {
        state,
        previous,
        alpha: Math.max(0, Math.min(1, accumulator / TICK_MS)),
        you: 0,
        status: { kind: 'playing', message: '', latencyMs: null, rematchVotes: [false], setup },
      };
    },

    drainEvents() {
      const drained = events;
      events = [];
      return drained;
    },

    configure(next) {
      setup = next;
    },

    rematch() {
      if (state.phase === PHASE.MATCH_OVER) start();
    },

    /** Solo only: freezes the simulation. Time spent paused is discarded. */
    setPaused(value) {
      paused = value;
    },

    destroy() {
      paused = true;
      events = [];
    },
  };
}
