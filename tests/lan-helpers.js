// Shared by the LAN tests: virtual time, an in-memory network, and players.
import assert from 'node:assert/strict';
import { aimTowards, encodeInput, hashState, serializeState, INPUT, SCALE } from '../src/sim/index.js';

export function createRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

/** Replaces the timers and performance.now of this process. Returns the controls. */
export function installVirtualTime() {
  let time = 1000;
  let nextId = 1;
  const timers = new Map();
  const add = (callback, delay, every) => {
    const id = nextId++;
    timers.set(id, { id, at: time + Math.max(0, delay || 0), callback, every });
    return id;
  };
  const original = {
    setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval,
    clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval,
  };
  const originalNow = performance.now;
  Object.defineProperty(performance, 'now', { value: () => time, configurable: true, writable: true });
  globalThis.setTimeout = (callback, delay) => add(callback, delay, 0);
  globalThis.setInterval = (callback, delay) => add(callback, delay, Math.max(1, delay));
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  globalThis.clearInterval = globalThis.clearTimeout;
  return {
    now: () => time,
    run(ms) {
      const end = time + ms;
      for (;;) {
        let next = null;
        for (const t of timers.values()) {
          if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
        }
        if (!next) break;
        time = Math.max(time, next.at);
        if (next.every) next.at += next.every;
        else timers.delete(next.id);
        next.callback();
      }
      time = end;
    },
    restore() {
      Object.assign(globalThis, original);
      Object.defineProperty(performance, 'now', { value: originalNow, configurable: true, writable: true });
    },
  };
}

/** One direction of a connection: in order, like TCP, but late and uneven. */
export function createLink(network) {
  let last = 0;
  const queue = []; // timers alone may swap messages due within a millisecond
  return (deliver) => {
    queue.push(deliver);
    const { latency = 0, jitter = 0, random = Math.random } = network; // may change while open
    const at = Math.max(last, performance.now() + latency + jitter * random());
    last = at;
    setTimeout(() => queue.shift()(), at - performance.now());
  };
}

/** A WebSocket class whose instances talk to `matchHost` through memory. */
export function createMemorySocket(matchHost, network = {}) {
  return class MemorySocket {
    static instances = [];

    constructor() {
      if (network.down) throw new Error('offline');
      MemorySocket.instances.push(this);
      this.readyState = 0;
      this.up = createLink(network);
      this.down = createLink(network);
      this.cut = false; // silently loses everything, like a pulled cable
      this.up(() => {
        if (this.readyState !== 0) return;
        this.server = matchHost.connect({
          send: (data) => this.down(() => { if (this.readyState === 1 && !this.cut) this.onmessage?.({ data }); }),
          close: () => this.down(() => this.finish()),
        });
        this.down(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.onopen?.({});
        });
      });
    }

    send(data) { this.up(() => { if (!this.cut) this.server?.receive(data); }); }

    finish() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.server?.disconnect();
      this.onclose?.({});
    }

    close() {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      this.up(() => this.finish());
    }

    /** The network fails and both ends notice. */
    drop() { this.finish(); }
  };
}

/** Random movement in short bursts, firing often, sometimes hunting the opponent. */
export function createBot(random) {
  let input = 0;
  let left = 0;
  return (state, me) => {
    if (left-- <= 0) {
      left = 3 + Math.floor(random() * 25);
      input = Math.floor(random() * 65536);
      if (state && random() < 0.6) {
        const a = state.players[me];
        const b = state.players[1 - me];
        const dx = Math.abs(b.x - a.x) < 20 * SCALE ? 0 : Math.sign(b.x - a.x);
        const dy = Math.abs(b.y - a.y) < 20 * SCALE ? 0 : Math.sign(b.y - a.y);
        const buttons = [INPUT.LEFT, 0, INPUT.RIGHT][dx + 1] | [INPUT.UP, 0, INPUT.DOWN][dy + 1] | INPUT.FIRE;
        input = encodeInput(buttons, aimTowards(b.x - a.x, b.y - a.y));
      }
    }
    return input;
  };
}

/** Drives a session like the app does and records what a player would notice. */
export function createPlayer(session, { bot = () => 0, frameMs = 1000 / 60 } = {}) {
  const player = {
    session, bot, events: [], kinds: [], ahead: [], jumps: [], phantomKills: 0, frames: 0,
    frame() {
      session.update(performance.now(), player.bot(session.view().state, session.view().you));
      const view = session.view();
      player.frames++;
      player.events.push(...session.drainEvents());
      if (player.kinds.at(-1) !== view.status.kind) player.kinds.push(view.status.kind);
      if (view.state) player.watch(view);
    },
    watch(view) {
      const { state, previous, alpha } = view;
      const confirmed = session.inspect().confirmed;
      if (state.round === confirmed.round && (
        state.scores.join() !== confirmed.scores.join() || state.kills.length !== confirmed.kills.length)) player.phantomKills++;
      const running = view.status.kind === 'playing' && state.phase === 'playing' && previous.phase === 'playing';
      const shown = state.players.map((p, i) => ({
        x: (previous.players[i].x + (p.x - previous.players[i].x) * alpha) / SCALE,
        y: (previous.players[i].y + (p.y - previous.players[i].y) * alpha) / SCALE,
        alive: p.alive,
      }));
      if (running && player.shown) {
        const ms = performance.now() - player.shownAt;
        const moved = shown.map((p, i) => (p.alive && player.shown[i].alive
          ? Math.hypot(p.x - player.shown[i].x, p.y - player.shown[i].y) - 0.24 * ms : 0));
        player.jumps.push(moved);
        player.ahead.push(session.inspect().aheadTicks);
      }
      player.shown = running ? shown : null;
      player.shownAt = performance.now();
    },
    timer: null,
    start() { player.timer = setInterval(player.frame, frameMs); return player; },
    stop() { clearInterval(player.timer); },
  };
  return player;
}

/** Everything about the match in comparable form, ghosts' recordings included. */
export const snapshot = (state) => ({
  hash: hashState(state),
  state: JSON.parse(JSON.stringify(serializeState(state))), // serializeState shares objects with the state
});

/**
 * Logs the host's hash at every tick, so a client can be compared with the host
 * as it was at the tick that client has reached. Returns the comparison, which
 * is false when the host ran past that tick without being seen there.
 */
export function watchHost(matchHost) {
  const { poll } = matchHost;
  const hashes = new Map();
  matchHost.poll = () => {
    poll();
    const { state, match } = matchHost;
    if (state) hashes.set(`${match}:${state.tick}`, hashState(state));
  };
  return (session) => {
    const { confirmed } = session.inspect();
    const expected = hashes.get(`${matchHost.match}:${confirmed.tick}`);
    if (expected === undefined) return false;
    assert.equal(hashState(confirmed), expected, `tick ${confirmed.tick}`);
    if (confirmed.recordings[0].at(-1)?.round === matchHost.state.recordings[0].at(-1)?.round) {
      assert.deepEqual(confirmed.recordings, matchHost.state.recordings);
    }
    return true;
  };
}

export function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}
