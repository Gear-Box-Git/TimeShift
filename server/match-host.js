// The authoritative match: two seats and any AI players, one simulation, no knowledge of sockets.
// The owner supplies a clock, calls poll() often, and hands over text messages.
import { randomBytes } from 'node:crypto';
import { createBot, DEFAULT_LEVEL } from '../src/ai/bot.js';
import {
  createMatch, hashState, neutralInput, PHASE, releaseButtons, serializeState, step, TICK_MS,
} from '../src/sim/index.js';
import {
  cleanName, LAN_HUMANS, MAX_FUTURE_TICKS, parseClientMessage, PROTOCOL_VERSION, SEAT_HOLD_MS,
} from '../src/net/protocol.js';

// How long one seat may keep a match paused in total. Enough for a full hold and
// a second drop, but nobody can stall a match by coming back every 19 seconds.
export const TOTAL_HOLD_FACTOR = 1.5;
export const START_DELAY_MS = 500;
export const RESUME_DELAY_MS = 1500;
const BROADCAST_TICKS = 2;
const HASH_TICKS = 30;
// Behind by more than this (the machine slept), the host drops the lost time
// instead of racing through it.
const MAX_CATCH_UP_MS = 250;
const STATE_REQUEST_INTERVAL_MS = 1000;
const MAX_BAD_MESSAGES = 20;
const MAX_MESSAGES_PER_SECOND = 600;

export function createMatchHost({
  now = () => performance.now(),
  createToken = () => randomBytes(16).toString('hex'),
  seatHoldMs = SEAT_HOLD_MS,
} = {}) {
  // waiting: a seat is empty and there is no match. paused: a seat's owner dropped.
  let mode = 'waiting';
  let awakeAt = now(); // when we last ran at all
  let state = null;
  let match = 0;
  let timeline = 0;
  let anchorTime = 0; // when anchorTick is due
  let anchorTick = 0;
  let batchStart = 0;
  let batch = []; // authoritative inputs not yet broadcast, one per player and tick
  let batchHash = null;
  let votes = [false, false];
  let setup = { bots: 0, level: DEFAULT_LEVEL }; // for the next match
  let bots = []; // the AI players of this match, seated after the people
  const seats = [null, null];

  const dueTime = (tick) => anchorTime + (tick - anchorTick) * TICK_MS;

  function send(connection, message) {
    try {
      connection.transport.send(JSON.stringify(message));
    } catch {
      // A broken transport reports itself through disconnect().
    }
  }

  /** Hangs up. Whatever else the client says is ignored. */
  function close(connection) {
    connection.open = false;
    connection.transport.close();
  }

  // While this machine slept nobody could reconnect, so held seats are owed that time.
  function noticeSleep() {
    const time = now();
    const asleep = time - awakeAt;
    awakeAt = time;
    if (asleep <= MAX_CATCH_UP_MS) return;
    for (const seat of seats) if (seat && !seat.connection) seat.deadline += asleep;
  }

  function toSeats(build) {
    seats.forEach((seat) => {
      if (seat?.connection) send(seat.connection, build(seat));
    });
  }

  /** Every sync follows a flush, so its tick is where the receiver stands. */
  function sync(seat, { withState = false, resume = false, note = null } = {}) {
    if (!seat.connection) return;
    const other = seats.find((s) => s && s !== seat);
    send(seat.connection, {
      t: 'sync', mode, g: timeline, match, resume, note,
      votes: [...votes],
      ...setup,
      names: seats.map((s) => s?.name ?? null),
      tick: state ? state.tick : 0,
      in: mode === 'running' ? dueTime(state.tick) - now() : 0,
      hold: mode === 'paused' && other && !other.connection ? Math.max(0, other.deadline - now()) : 0,
      state: withState && state ? serializeState(state) : undefined,
    });
  }

  function syncAll(options) {
    for (const seat of seats) if (seat) sync(seat, options);
  }

  function flush() {
    if (batch.length > 0) {
      const base = { t: 'ticks', n: batchStart, i: batch, p: anchorTick + (now() - anchorTime) / TICK_MS };
      if (batchHash) base.h = batchHash;
      toSeats((seat) => (seat.margin ? { ...base, m: seat.margin } : base));
      for (const seat of seats) if (seat) seat.margin = null;
    }
    batch = [];
    batchHash = null;
  }

  function newTimeline(delay) {
    flush();
    timeline++;
    anchorTime = now() + delay;
    anchorTick = state.tick;
    for (const seat of seats) {
      if (!seat) continue;
      seat.inputs.clear();
      seat.held = releaseButtons(seat.held);
      seat.margin = null;
    }
  }

  function startMatch() {
    state = createMatch({ humans: LAN_HUMANS, bots: setup.bots });
    bots = Array.from({ length: setup.bots }, () => createBot({ level: setup.level }));
    match++;
    votes = [false, false];
    for (const seat of seats) seat.holdLeft = seatHoldMs * TOTAL_HOLD_FACTOR;
    mode = 'running';
    newTimeline(START_DELAY_MS);
    syncAll({ withState: true });
  }

  /** The seat lost its connection: hold it, if it has any time left. */
  function drop(seat) {
    seat.connection = null;
    if (mode === 'waiting') {
      seats[seat.index] = null;
    } else if (seat.holdLeft <= 0) {
      vacate(seat, 'expired');
    } else {
      seat.hold = Math.min(seatHoldMs, seat.holdLeft);
      seat.deadline = now() + seat.hold;
      flush();
      mode = 'paused';
      syncAll();
    }
  }

  function resumeIfComplete(rejoined) {
    if (seats.every((seat) => seat?.connection)) {
      mode = state.phase === PHASE.MATCH_OVER ? 'over' : 'running';
      newTimeline(RESUME_DELAY_MS);
    }
    for (const seat of seats) sync(seat, { withState: seat === rejoined, resume: true });
  }

  /** The match cannot go on without this seat's owner. */
  function vacate(seat, note) {
    flush();
    seats[seat.index] = null;
    mode = 'waiting';
    state = null;
    votes = [false, false];
    for (const other of seats) {
      if (!other) continue;
      if (other.connection) sync(other, { note });
      else seats[other.index] = null;
    }
  }

  function join(connection, { v, token, name }) {
    if (v !== PROTOCOL_VERSION) {
      send(connection, { t: 'bye', why: 'version' });
      connection.transport.close();
      return;
    }
    const findKnown = () => token && seats.find((seat) => seat && seat.token === token);
    const old = findKnown()?.connection;
    if (old) {
      // A second tab, or a reload that beat the news of the old socket closing.
      const { seat } = old;
      old.seat = null;
      send(old, { t: 'bye', why: 'replaced' });
      close(old);
      drop(seat);
    }
    const known = findKnown();
    if (known) {
      // Every return also costs the opponent the resume delay.
      known.holdLeft -= known.hold - (known.deadline - now()) + RESUME_DELAY_MS;
      seatConnection(known, connection);
      resumeIfComplete(known);
      return;
    }
    const index = seats.indexOf(null);
    if (index < 0) {
      send(connection, { t: 'full' });
      close(connection);
      return;
    }
    const seat = {
      index, name: cleanName(name) || `Player ${index + 1}`, token: createToken(), connection: null, lastStateAt: -Infinity,
      inputs: new Map(), // tick -> input, for ticks not simulated yet
      held: neutralInput(index), // used by the latest tick
      margin: null,
      holdLeft: 0, hold: 0, deadline: 0, // ms left this match, ms granted now, and its end
    };
    seats[index] = seat;
    seatConnection(seat, connection);
    if (seats.every(Boolean)) startMatch();
    else sync(seat);
  }

  function seatConnection(seat, connection) {
    seat.connection = connection;
    connection.seat = seat;
    send(connection, { t: 'hi', seat: seat.index, token: seat.token });
  }

  function receiveInput(seat, { g, n, b }) {
    if (mode !== 'running' || g !== timeline) return;
    b.forEach((input, offset) => {
      const tick = n + offset;
      if (tick < state.tick || tick > state.tick + MAX_FUTURE_TICKS) return;
      if (!seat.inputs.has(tick)) seat.inputs.set(tick, input);
    });
    const last = n + b.length - 1;
    if (last > state.tick + MAX_FUTURE_TICKS) return;
    const margin = Math.round((dueTime(last) - now()) * 10) / 10;
    if (!seat.margin || margin < seat.margin[1]) seat.margin = [last, margin];
  }

  function handle(connection, message) {
    const { seat } = connection;
    if (message.t === 'ping') {
      send(connection, { t: 'pong', c: message.c });
    } else if (!seat) {
      if (message.t === 'join') join(connection, message);
    } else if (message.t === 'input') {
      receiveInput(seat, message);
    } else if (message.t === 'idle') {
      seat.inputs.clear();
      seat.held = releaseButtons(seat.held);
    } else if (message.t === 'desync') {
      if (!state || now() - seat.lastStateAt < STATE_REQUEST_INTERVAL_MS) return;
      seat.lastStateAt = now();
      flush();
      sync(seat, { withState: true });
    } else if (message.t === 'setup') {
      flush();
      setup = { bots: message.bots, level: message.level };
      syncAll();
    } else if (message.t === 'rematch') {
      if (mode !== 'over' || votes[seat.index]) return;
      votes[seat.index] = true;
      if (votes.every(Boolean)) startMatch();
      else syncAll();
    } else if (message.t === 'leave') {
      evict(connection);
    }
  }

  /** Ends a connection and gives up its seat. */
  function evict(connection) {
    const { seat } = connection;
    connection.seat = null;
    if (seat) {
      seat.connection = null;
      vacate(seat, 'left');
    }
    close(connection);
  }

  function tick() {
    const inputs = seats.map((seat) => {
      seat.held = seat.inputs.get(state.tick) ?? seat.held;
      seat.inputs.delete(state.tick);
      return seat.held;
    });
    inputs.push(...bots.map((bot, i) => bot(state, seats.length + i)));
    if (batch.length === 0) batchStart = state.tick;
    step(state, inputs);
    batch.push(...inputs);
    const over = state.phase === PHASE.MATCH_OVER;
    if (over || state.tick % HASH_TICKS === 0) batchHash = [state.tick, hashState(state)];
    if (over) {
      flush();
      mode = 'over';
      syncAll();
    } else if (batch.length >= BROADCAST_TICKS * inputs.length) {
      flush();
    }
  }

  return {
    /** transport: { send(text), close() } */
    connect(transport) {
      const connection = { transport, seat: null, open: true };
      let bad = 0;
      let windowStart = now();
      let windowCount = 0;
      return {
        receive(text) {
          if (!connection.open) return;
          noticeSleep();
          if (now() - windowStart >= 1000) {
            windowStart = now();
            windowCount = 0;
          }
          const message = parseClientMessage(text);
          if (!message) bad++;
          if (++windowCount > MAX_MESSAGES_PER_SECOND || bad > MAX_BAD_MESSAGES) {
            evict(connection);
            return;
          }
          if (message) handle(connection, message);
        },
        disconnect() {
          if (!connection.open) return;
          connection.open = false;
          noticeSleep();
          const { seat } = connection;
          connection.seat = null;
          if (seat) drop(seat);
        },
        get seated() { return connection.seat !== null; },
      };
    },

    /** Runs every tick that is due. */
    poll() {
      noticeSleep();
      const time = now();
      if (mode === 'paused') {
        const expired = seats.find((seat) => seat && !seat.connection && time >= seat.deadline);
        if (expired) vacate(expired, 'expired');
        return;
      }
      if (mode === 'running' && time - dueTime(state.tick) > MAX_CATCH_UP_MS) {
        newTimeline(0);
        syncAll();
      }
      while (mode === 'running' && time >= dueTime(state.tick)) tick();
    },

    /** Ends everything for everyone. */
    close() {
      for (const seat of seats) {
        if (!seat?.connection) continue;
        send(seat.connection, { t: 'bye', why: 'closed' });
        seat.connection.transport.close();
      }
    },

    get people() { return seats.filter(Boolean).length; },
    get mode() { return mode; },
    get state() { return state; },
    get match() { return match; },
    get timeline() { return timeline; },
  };
}
