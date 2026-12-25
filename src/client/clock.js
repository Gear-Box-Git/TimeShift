// Round-clock facts that the sim state holds only indirectly.
import { COUNTDOWN_TICKS, PHASE, ROUND_OVER_TICKS, ROUND_TICKS } from '../sim/index.js';

/** Ticks of the current round that have been played, in any phase. */
export function roundTick(state) {
  switch (state.phase) {
    case PHASE.PLAYING: return state.phaseTick;
    case PHASE.ROUND_OVER: return ROUND_TICKS;
    // A match can only end on an elimination.
    case PHASE.MATCH_OVER: return (state.kills.at(-1)?.tick ?? 0) + 1;
    default: return 0;
  }
}

/** Playhead position, 0 to 1. It rewinds between rounds. */
export function playhead(state) {
  if (state.phase === PHASE.ROUND_OVER) return (1 - state.phaseTick / ROUND_OVER_TICKS) ** 2;
  return roundTick(state) / ROUND_TICKS;
}

/** 3, 2, 1 while the pre-round countdown runs, otherwise null. */
export function countdownNumber(state) {
  if (state.phase !== PHASE.COUNTDOWN) return null;
  return Math.max(1, Math.ceil(((COUNTDOWN_TICKS - state.phaseTick) / COUNTDOWN_TICKS) * 3));
}
