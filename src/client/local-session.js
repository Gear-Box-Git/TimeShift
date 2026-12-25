// Two players on one keyboard: the simulation runs right here at a fixed 60 Hz.
import { PHASE, TICK_MS, cloneState, createMatch, step } from '../sim/index.js';

// After a stall (hidden tab, slow frame) skip the lost time instead of racing through it.
const MAX_CATCH_UP_MS = 100;
// Absorbs floating point error so that 60 frames of 1000/60 ms make 60 ticks.
const EPSILON_MS = 1e-6;

export function createLocalSession() {
  let state = createMatch();
  let previous = state;
  let events = [];
  let lastMs = null;
  let accumulator = 0;
  let paused = false;

  return {
    update(nowMs, inputs) {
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
        for (const event of step(state, inputs)) events.push(event);
      }
    },

    view() {
      return {
        state,
        previous,
        alpha: Math.max(0, Math.min(1, accumulator / TICK_MS)),
        localPlayers: [0, 1],
        status: { kind: 'playing', message: '', latencyMs: null, rematchVotes: [false, false] },
      };
    },

    drainEvents() {
      const drained = events;
      events = [];
      return drained;
    },

    rematch() {
      if (state.phase !== PHASE.MATCH_OVER) return;
      state = createMatch();
      previous = state;
      events = [];
      accumulator = 0;
    },

    /** Local only: freezes the simulation. Time spent paused is discarded. */
    setPaused(value) {
      paused = value;
    },

    destroy() {
      paused = true;
      events = [];
    },
  };
}
