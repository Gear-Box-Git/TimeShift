// The match that plays itself on the menu.
import { createBot } from '../ai/bot.js';
import { PHASE, TICK_MS, cloneState, createMatch, step } from '../sim/index.js';

const PLAYERS = 3;
const WARM_UP_ROUNDS = 2; // so that ghosts are on show from the first frame

export function createDemo() {
  const status = { kind: 'playing', message: '', latencyMs: null, rematchVotes: [], setup: null };
  let bots;
  let state;
  let previous;
  let events = [];
  let lastMs = null;
  let accumulator = 0;

  const advance = () => step(state, bots.map((bot, player) => bot(state, player)));

  function restart() {
    do {
      state = createMatch({ humans: 0, bots: PLAYERS });
      bots = state.players.map(() => createBot({ level: 'easy' }));
      while (state.phase !== PHASE.MATCH_OVER
        && !(state.round > WARM_UP_ROUNDS && state.phase === PHASE.PLAYING && state.phaseTick === 90)) advance();
    } while (state.phase === PHASE.MATCH_OVER);
    previous = state;
  }
  restart();

  return {
    update(nowMs) {
      accumulator += lastMs === null ? 0 : Math.max(0, Math.min(100, nowMs - lastMs));
      lastMs = nowMs;
      while (accumulator >= TICK_MS) {
        accumulator -= TICK_MS;
        previous = cloneState(state);
        events.push(...advance());
        if (state.phase === PHASE.MATCH_OVER) restart();
      }
    },
    view: () => ({ state, previous, alpha: accumulator / TICK_MS, you: null, status }),
    drainEvents() {
      const drained = events;
      events = [];
      return drained;
    },
  };
}
