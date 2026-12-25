// The match that plays itself on the menu.
import {
  DIRECTIONS, INPUT, PHASE, TICK_MS, cloneState, createMatch, step,
} from '../sim/index.js';

const WARM_UP_ROUNDS = 3; // so that ghosts are on show from the first frame

function directionByte([dx, dy]) {
  return (dx > 0 ? INPUT.RIGHT : 0) | (dx < 0 ? INPUT.LEFT : 0)
    | (dy > 0 ? INPUT.DOWN : 0) | (dy < 0 ? INPUT.UP : 0);
}

// Wanders, sometimes turns towards the opponent, and shoots now and then.
function createBot(owner) {
  let move = 0;
  let nextDecision = 0;
  return (state) => {
    if (state.phase !== PHASE.PLAYING) {
      nextDecision = 0;
      return 0;
    }
    let fire = 0;
    if (state.phaseTick >= nextDecision) {
      nextDecision = state.phaseTick + 14 + Math.floor(Math.random() * 26);
      const me = state.players[owner];
      const enemy = state.players[1 - owner];
      const angle = Math.atan2(enemy.y - me.y, enemy.x - me.x);
      const towards = (Math.round(angle / (Math.PI / 4)) + 8) % 8;
      const facing = Math.random() < 0.35 ? towards : Math.floor(Math.random() * 8);
      move = directionByte(DIRECTIONS[facing]);
      fire = Math.random() < 0.6 ? INPUT.FIRE : 0;
    }
    return move | fire;
  };
}

export function createDemo() {
  const bots = [createBot(0), createBot(1)];
  const status = { kind: 'playing', message: '', latencyMs: null, rematchVotes: [false, false] };
  let state;
  let previous;
  let events = [];
  let lastMs = null;
  let accumulator = 0;

  function restart() {
    do {
      state = createMatch();
      while (state.phase !== PHASE.MATCH_OVER
        && !(state.round > WARM_UP_ROUNDS && state.phase === PHASE.PLAYING && state.phaseTick === 90)) {
        step(state, bots.map((bot) => bot(state)));
      }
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
        events.push(...step(state, bots.map((bot) => bot(state))));
        if (state.phase === PHASE.MATCH_OVER) restart();
      }
    },
    view: () => ({ state, previous, alpha: accumulator / TICK_MS, localPlayers: [0, 1], status }),
    drainEvents() {
      const drained = events;
      events = [];
      return drained;
    },
  };
}
