// Client-side prediction. `confirmed` advances only with the host's inputs, so
// it is always exactly the host's state. `predicted` is a copy of it run ahead
// with our own inputs and the other players' last known ones, and is rebuilt
// whenever the confirmed state moves.
//
// Predictions can be wrong about who gets hit, so they never eliminate anyone,
// score or end the match: those show up only once confirmed.
import {
  cloneState, neutralInput, PHASE, releaseButtons, ROUND_TICKS, SCALE, step,
} from '../sim/index.js';

export const MAX_PREDICTED_TICKS = 30;
const BLEND_MS = 70; // time constant for absorbing a corrected position
const MAX_BLEND = 160 * SCALE; // beyond this it is a teleport, not a correction
const COSMETIC_EVENTS = new Set(['fire', 'wallHit']);
const STALE_COSMETIC_TICKS = 60;
// A predicted shot not confirmed after this long did not happen. A latency spike
// can delay the real one by many ticks, so shots are paired by order, not by tick.
const SHOT_EXPIRY_TICKS = MAX_PREDICTED_TICKS;

export function createPredictor(seat, initialState) {
  let confirmed = initialState;
  let predicted = null;
  let previous = null;
  let rebuild = true;
  let blocked = false; // the last tick of a round, with a match point undecided
  let doomed = false; // the prediction has us hit, so our next shots are doubtful
  let furthest = initialState.tick; // the most advanced tick ever predicted
  let held = initialState.players.map((_, i) => neutralInput(i)); // inputs used by the latest confirmed tick
  let events = []; // { tick, event }
  let shots = []; // ticks of our shots already announced but not confirmed yet
  let firedAhead = 0; // our shots between the confirmed and the predicted state
  const inputs = new Map(); // our own inputs from the confirmed tick on
  const offsets = initialState.players.map(() => ({ x: 0, y: 0 }));

  const isOwnShot = (event) => event.type === 'fire' && event.owner === seat && event.ghostRound === null;

  function predictTick() {
    const tick = predicted.tick;
    const everyone = [...held];
    let own = inputs.get(tick);
    for (let t = tick - 1; own === undefined && t >= confirmed.tick; t--) own = inputs.get(t);
    everyone[seat] = own ?? held[seat];

    const scores = [...predicted.scores];
    const kills = predicted.kills.length;
    const { phaseTick } = predicted;
    const happened = step(predicted, everyone);
    const hits = happened.filter((event) => event.type === 'eliminated');
    if (hits.length > 0) {
      for (const { victim } of hits) {
        predicted.players[victim].alive = true;
        if (victim === seat) doomed = true;
      }
      predicted.scores = scores;
      predicted.kills.length = kills;
      if (predicted.phase === PHASE.MATCH_OVER) {
        predicted.phase = PHASE.PLAYING;
        predicted.phaseTick = phaseTick + 1;
        predicted.winner = null;
        blocked = predicted.phaseTick >= ROUND_TICKS;
      }
    }

    const shot = happened.find(isOwnShot);
    if (shot) firedAhead++;
    if (predicted.tick <= furthest) return;
    furthest = predicted.tick;
    // After a correction this may be a shot we announced at another tick.
    if (shot && !doomed && firedAhead > shots.length) {
      shots.push(tick);
      events.push({ tick, event: shot });
    }
  }

  function advance(target) {
    while (predicted.tick < target && !blocked && predicted.phase !== PHASE.MATCH_OVER) {
      if (predicted.tick === target - 1) previous = cloneState(predicted);
      predictTick();
    }
  }

  // Keeps each player drawn where they were, then lets the difference fade.
  function absorbCorrection(before) {
    predicted.players.forEach((player, i) => {
      const old = before.players[i];
      const offset = offsets[i];
      const x = old.x + offset.x - player.x;
      const y = old.y + offset.y - player.y;
      const continuous = before.round === predicted.round && old.alive && player.alive
        && Math.abs(x) < MAX_BLEND && Math.abs(y) < MAX_BLEND;
      offset.x = continuous ? x : 0;
      offset.y = continuous ? y : 0;
    });
  }

  function drawn(state) {
    if (offsets.every(({ x, y }) => x === 0 && y === 0)) return state;
    return {
      ...state,
      players: state.players.map((player, i) => ({
        ...player, x: player.x + Math.round(offsets[i].x), y: player.y + Math.round(offsets[i].y),
      })),
    };
  }

  return {
    /**
     * Replaces the confirmed state with the host's own copy. Events of the ticks
     * in between (after a reconnect, at most the few seconds the host took to
     * notice the drop) are lost: the state shows their outcome, not when or how.
     */
    load(state) {
      confirmed = state;
      furthest = Math.max(furthest, state.tick);
      shots = shots.filter((t) => t >= state.tick);
      for (const tick of inputs.keys()) if (tick < state.tick) inputs.delete(tick);
      rebuild = true;
    },

    /** Everything not confirmed yet is void: the host began a new timeline. */
    clearInputs() {
      inputs.clear();
      shots = [];
      held = held.map(releaseButtons);
      furthest = confirmed.tick;
      rebuild = true;
    },

    /** @param used the host's inputs for this tick, one per player */
    confirm(used) {
      const { tick } = confirmed;
      held = used;
      inputs.delete(tick);
      for (const event of step(confirmed, held)) {
        if (isOwnShot(event) && shots.length > 0) shots.shift();
        else events.push({ tick, event });
      }
      shots = shots.filter((t) => t > tick - SHOT_EXPIRY_TICKS);
      furthest = Math.max(furthest, confirmed.tick);
      rebuild = true;
    },

    setInput(tick, input) {
      inputs.set(tick, input);
    },

    /** Runs the prediction so that its state.tick is `target`, if it can be. */
    predict(target, elapsedMs) {
      const fade = Math.exp(-elapsedMs / BLEND_MS);
      for (const offset of offsets) {
        offset.x = Math.abs(offset.x) < SCALE / 4 ? 0 : offset.x * fade;
        offset.y = Math.abs(offset.y) < SCALE / 4 ? 0 : offset.y * fade;
      }
      const limit = Math.min(target, confirmed.tick + MAX_PREDICTED_TICKS);
      if (rebuild) {
        const before = predicted;
        predicted = cloneState(confirmed);
        previous = predicted;
        blocked = false;
        doomed = false;
        firedAhead = 0;
        rebuild = false;
        if (before) {
          // Compare like with like: the same tick, before and after.
          advance(Math.min(before.tick, limit));
          absorbCorrection(before);
        }
      }
      advance(limit);
    },

    drainEvents() {
      const recent = events.filter(({ tick, event }) => (
        !COSMETIC_EVENTS.has(event.type) || tick > confirmed.tick - STALE_COSMETIC_TICKS));
      events = [];
      return recent.map(({ event }) => event);
    },

    // Nobody drains events while the tab is hidden; keep only what matters.
    trimEvents() {
      if (events.length < 1000) return;
      events = events.filter(({ event }) => !COSMETIC_EVENTS.has(event.type));
    },

    get confirmed() { return confirmed; },
    get tick() { return predicted ? predicted.tick : confirmed.tick; },
    get state() { return drawn(predicted ?? confirmed); },
    get previous() { return drawn(previous ?? confirmed); },
  };
}
