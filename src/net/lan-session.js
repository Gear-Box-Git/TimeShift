// A LAN game seen from one player's browser. See docs/ARCHITECTURE.md for the
// session interface, protocol.js for the messages and predictor.js for rollback.
//
// Our clock (`position`, in ticks) runs ahead of the host's by just enough for
// our inputs to arrive before the tick that uses them. The host reports how
// early each batch came; from that we know the least lead that would have
// worked, and steer slowly towards the worst case of the last two seconds.
import { deserializeState, hashState, PHASE, TICK_MS } from '../sim/index.js';
import { MAX_INPUT_BATCH, PROTOCOL_VERSION, SEAT_TOKEN_KEY } from './protocol.js';
import { createPredictor, MAX_PREDICTED_TICKS } from './predictor.js';

const SERVICE_MS = 250;
const PING_MS = 500;
const SILENCE_LIMIT_MS = 3000;
const CONNECT_TIMEOUT_MS = 4000;
const FIRST_CONNECT_LIMIT_MS = 15_000;
const RECONNECT_LIMIT_MS = 60_000;
const RETRY_MIN_MS = 100;
const RETRY_MAX_MS = 2000;
const HIDDEN_AFTER_MS = 300; // no update() for this long: the tab is not drawing

const LEAD_WINDOW_MS = 2000;
const SAFETY_TICKS = 0.25;
const UNMEASURED_LEAD_TICKS = 2; // on top of the round trip, before any feedback
const SNAP_TICKS = 10;

const WAITING_MESSAGES = {
  left: 'Your opponent left. Waiting for a new one…',
  expired: 'Your opponent did not come back. Waiting for a new one…',
};
const BYE_MESSAGES = {
  replaced: 'You joined this match from another window.',
  closed: 'The host closed the match.',
  version: 'The other computer has a different version of Time Shift. Install the same one on both.',
};

const clock = () => performance.now();

export function createLanSession({ url, name, storage = null, WebSocketImpl = globalThis.WebSocket }) {
  let socket = null;
  let connectedOnce = false;
  let final = null; // { kind, message } once the session cannot recover
  let destroyed = false;
  let lostAt = clock(); // when we last had, or began wanting, a connection
  let openedAt = 0;
  let heardAt = 0;
  let servicedAt = clock();
  let pingedAt = -Infinity;
  let retryTimer = null;
  let retryDelay = RETRY_MIN_MS;
  let token = readToken();
  let roundTrip = null;

  let seat = null;
  let sync = null; // the latest sync message
  let syncedAt = 0;
  let predictor = null;
  let match = null; // the match number `predictor` belongs to
  let leftoverEvents = []; // undrained events of a match that is gone
  let resuming = false;

  let phase = 0; // position = nowMs / TICK_MS + phase
  let phaseKnown = false;
  let position = 0;
  let sampledTick = -1; // the last tick we sent an input for
  let frameTicks = 1; // time between updates, averaged
  let updatedAt = clock();
  let lastNowMs = null;
  let hidden = false;
  let hostClock = null; // { tick, at }: where the host was when a message arrived
  let sentPhases = new Map(); // tick -> the phase that would have been just enough to send it when we did
  let neededPhases = []; // { at, phase }
  const stats = { corrections: 0, late: 0, measured: 0 };

  function readToken() {
    try {
      return storage?.getItem(SEAT_TOKEN_KEY) || null;
    } catch {
      return null;
    }
  }

  function writeToken(value) {
    token = value;
    try {
      if (value) storage?.setItem(SEAT_TOKEN_KEY, value);
      else storage?.removeItem(SEAT_TOKEN_KEY);
    } catch {
      // Without storage a dropped connection still recovers, only a reload does not.
    }
  }

  /** Returns whether the message went out. */
  function send(message) {
    if (socket?.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false; // the close event follows
    }
  }

  // --- Connection ---------------------------------------------------------

  function connect() {
    retryTimer = null;
    openedAt = clock();
    heardAt = openedAt;
    let opened;
    try {
      opened = new WebSocketImpl(url);
    } catch {
      dropped();
      return;
    }
    socket = opened;
    // A socket we gave up on must not disturb its successor.
    const current = (handler) => (event) => { if (socket === opened) handler(event); };
    opened.onopen = current(() => {
      heardAt = clock();
      send({ t: 'join', v: PROTOCOL_VERSION, name, token: token ?? undefined });
      ping();
    });
    opened.onmessage = current((event) => {
      heardAt = clock();
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      receive(message);
    });
    opened.onclose = current(dropped);
    opened.onerror = () => {}; // close follows
  }

  function abandonSocket() {
    const old = socket;
    socket = null;
    try {
      old?.close();
    } catch {
      // Already gone.
    }
  }

  function dropped() {
    if (final || destroyed) return;
    abandonSocket();
    if (sync) {
      lostAt = clock();
      sync = null;
      predictor?.clearInputs();
    }
    const limit = connectedOnce ? RECONNECT_LIMIT_MS : FIRST_CONNECT_LIMIT_MS;
    if (clock() - lostAt > limit) {
      finish('ended', connectedOnce ? 'The connection to the host was lost.' : 'Could not reach that match. It may have closed, or a firewall may be blocking it.');
      return;
    }
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 1.7);
  }

  function finish(kind, message) {
    final = { kind, message };
    clearInterval(serviceTimer);
    clearTimeout(retryTimer);
    abandonSocket();
  }

  function ping() {
    pingedAt = clock();
    send({ t: 'ping', c: pingedAt });
  }

  function service() {
    const time = clock();
    // After the machine slept, what the host sent meanwhile is still in the
    // queue behind this timer: give it a chance before calling the line dead.
    if (time - servicedAt > SILENCE_LIMIT_MS / 2) heardAt = Math.max(heardAt, time - SILENCE_LIMIT_MS / 2);
    servicedAt = time;
    if (!socket) return;
    if (socket.readyState === 0) {
      if (time - openedAt > CONNECT_TIMEOUT_MS) dropped();
    } else if (time - heardAt > SILENCE_LIMIT_MS) {
      dropped();
    } else if (time - pingedAt >= PING_MS) {
      ping();
    }
  }

  // --- Messages -----------------------------------------------------------

  function receive(message) {
    if (message.t === 'ticks') {
      receiveTicks(message);
    } else if (message.t === 'sync') {
      receiveSync(message);
    } else if (message.t === 'pong') {
      const sample = clock() - message.c;
      roundTrip = roundTrip === null ? sample : roundTrip + (sample - roundTrip) * 0.3;
    } else if (message.t === 'hi') {
      retryDelay = RETRY_MIN_MS;
      if (message.token !== token) endMatch(); // a new seat, so not our old match
      seat = message.seat;
      writeToken(message.token);
    } else if (message.t === 'full') {
      finish('full', 'This match already has two players.');
    } else if (message.t === 'bye') {
      finish('ended', BYE_MESSAGES[message.why] ?? 'The host ended the game.');
    }
  }

  function endMatch() {
    if (predictor) leftoverEvents.push(...predictor.drainEvents());
    predictor = null;
  }

  function receiveSync(message) {
    const newTimeline = !sync || message.g !== sync.g;
    connectedOnce = true;
    sync = message;
    syncedAt = clock();
    if (message.mode === 'waiting') {
      endMatch();
      return;
    }
    if (message.match !== match) {
      endMatch();
      match = message.match;
    }
    if (message.state) {
      const state = deserializeState(message.state);
      if (predictor) predictor.load(state);
      else predictor = createPredictor(seat, state);
    } else if (!predictor || predictor.confirmed.tick !== message.tick) {
      send({ t: 'desync' });
    }
    if (newTimeline || message.mode !== 'running') {
      predictor?.clearInputs();
      sampledTick = message.tick - 1;
      phaseKnown = false;
      sentPhases = new Map();
      neededPhases = [];
      resuming = message.resume;
      hostClock = { tick: message.tick - message.in / TICK_MS, at: syncedAt };
    }
  }

  function receiveTicks({ n, i, p, h, m }) {
    if (!predictor || !sync) return;
    const { confirmed } = predictor;
    if (n > confirmed.tick) {
      send({ t: 'desync' });
      return;
    }
    const count = confirmed.players.length;
    for (let k = 0; k < i.length; k += count) {
      if (n + k / count !== predictor.confirmed.tick) continue;
      predictor.confirm(i.slice(k, k + count));
      if (h && h[0] === predictor.confirmed.tick && h[1] !== hashState(predictor.confirmed)) {
        stats.corrections++;
        send({ t: 'desync' });
      }
    }
    predictor.trimEvents();

    const time = clock();
    hostClock = { tick: p, at: time };
    if (m) {
      const [tick, margin] = m;
      stats.measured++;
      if (margin < 0) stats.late++;
      if (sentPhases.has(tick)) neededPhases.push({ at: time, phase: sentPhases.get(tick) - margin / TICK_MS });
    }
    for (const tick of sentPhases.keys()) if (tick < predictor.confirmed.tick - 60) sentPhases.delete(tick);

    // Timers sleep in a hidden tab but messages still arrive, so this is where
    // we notice and stop the host from repeating whatever key was down.
    if (!hidden && time - updatedAt > HIDDEN_AFTER_MS) {
      hidden = true;
      send({ t: 'idle' });
    }
  }

  // --- Clock --------------------------------------------------------------

  function targetPhase(nowMs) {
    const time = clock();
    neededPhases = neededPhases.filter(({ at }) => time - at < LEAD_WINDOW_MS);
    // A tick is sent by the first update after it begins, so up to a frame late.
    const safety = SAFETY_TICKS + frameTicks;
    if (neededPhases.length > 0) return Math.max(...neededPhases.map((needed) => needed.phase)) + safety;
    const hostTick = hostClock.tick + (time - hostClock.at) / TICK_MS;
    return hostTick + (roundTrip ?? 0) / TICK_MS + UNMEASURED_LEAD_TICKS + safety - nowMs / TICK_MS;
  }

  function steer(nowMs, elapsedMs) {
    frameTicks += (Math.min(elapsedMs / TICK_MS, 4) - frameTicks) * 0.05;
    const error = targetPhase(nowMs) - phase;
    if (!phaseKnown || Math.abs(error) > SNAP_TICKS) {
      phase += error;
      phaseKnown = true;
    } else {
      // Being late costs inputs, so catch up faster than falling back.
      const ticks = elapsedMs / TICK_MS;
      phase += Math.max(-0.03 * ticks, Math.min(0.4 * ticks, error * 0.1));
    }
    position = nowMs / TICK_MS + phase;
  }

  function sample(nowMs, input) {
    const { confirmed } = predictor;
    const last = Math.min(Math.floor(position), confirmed.tick + MAX_PREDICTED_TICKS - 1);
    const first = Math.max(sampledTick + 1, confirmed.tick);
    if (last < first) return;
    const inputs = [];
    for (let tick = first; tick <= last; tick++) {
      predictor.setInput(tick, input);
      inputs.push(input);
    }
    sentPhases.set(last, last - nowMs / TICK_MS);
    sampledTick = last;
    for (let k = 0; k < inputs.length; k += MAX_INPUT_BATCH) {
      send({ t: 'input', g: sync.g, n: first + k, b: inputs.slice(k, k + MAX_INPUT_BATCH) });
    }
  }

  const isRunning = () => sync?.mode === 'running' && predictor !== null
    && predictor.confirmed.phase !== PHASE.MATCH_OVER;

  function status() {
    const describe = (kind, message = '') => ({
      kind, message,
      latencyMs: roundTrip === null ? null : Math.round(roundTrip),
      rematchVotes: sync ? [...sync.votes] : [false, false],
      setup: sync ? { bots: sync.bots, level: sync.level } : null,
      names: sync?.names ?? [],
    });
    if (final) return describe(final.kind, final.message);
    if (!sync) {
      return connectedOnce
        ? describe('reconnecting', 'Connection lost. Reconnecting…')
        : describe('connecting', 'Connecting to the host…');
    }
    const secondsLeft = (ms) => Math.max(0, Math.ceil((ms - (clock() - syncedAt)) / 1000));
    if (sync.mode === 'waiting') {
      return describe('waiting', WAITING_MESSAGES[sync.note] ?? 'Waiting for an opponent to join…');
    }
    if (sync.mode === 'paused') {
      return describe('paused', `Your opponent lost connection. Waiting ${secondsLeft(sync.hold)} s for them to return…`);
    }
    if (!predictor) return describe('connecting', 'Joining the match…');
    if (sync.mode === 'running' && resuming) return describe('resuming', `Resuming in ${Math.max(1, secondsLeft(sync.in))}…`);
    return describe('playing');
  }

  const serviceTimer = setInterval(service, SERVICE_MS);
  connect();

  return {
    update(nowMs, input) {
      if (final || destroyed) return;
      const elapsedMs = lastNowMs === null ? 0 : Math.max(0, nowMs - lastNowMs);
      lastNowMs = nowMs;
      updatedAt = clock();
      hidden = false;
      if (!predictor) return;
      if (isRunning()) {
        steer(nowMs, elapsedMs);
        if (position >= sync.tick) {
          resuming = false;
          sample(nowMs, input);
        }
        predictor.predict(sampledTick + 1, elapsedMs);
      } else {
        predictor.predict(predictor.confirmed.tick, elapsedMs);
      }
    },

    view() {
      const you = seat;
      if (!predictor) return { state: null, previous: null, alpha: 1, you, status: status() };
      // The prediction covers the tick we are in the middle of.
      const alpha = isRunning() ? Math.max(0, Math.min(1, position - (predictor.tick - 1))) : 1;
      return { state: predictor.state, previous: predictor.previous, alpha, you, status: status() };
    },

    drainEvents() {
      const events = [...leftoverEvents, ...(predictor?.drainEvents() ?? [])];
      leftoverEvents = [];
      return events;
    },

    configure({ bots, level }) {
      send({ t: 'setup', bots, level });
    },

    rematch() {
      if (sync?.mode === 'over') send({ t: 'rematch' });
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearInterval(serviceTimer);
      clearTimeout(retryTimer);
      // If the host cannot hear us leave, it holds the seat, and only the token
      // gets the player back in before the hold runs out.
      if (!final && send({ t: 'leave' })) writeToken(null);
      abandonSocket();
    },

    /** For tests and diagnostics; not part of the session interface. */
    inspect() {
      return {
        confirmed: predictor?.confirmed ?? null,
        aheadTicks: predictor ? predictor.tick - predictor.confirmed.tick : 0,
        ...stats,
      };
    },
  };
}
