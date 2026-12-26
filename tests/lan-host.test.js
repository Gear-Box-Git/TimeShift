import assert from 'node:assert/strict';
import test from 'node:test';
import { createMatchHost, RESUME_DELAY_MS, START_DELAY_MS } from '../server/match-host.js';
import { MAX_FUTURE_TICKS, parseClientMessage, PROTOCOL_VERSION, SEAT_HOLD_MS } from '../src/net/protocol.js';
import {
  AIM_STEPS, createMatch, deserializeState, encodeInput, hashState, INPUT, SCALE, step, TICK_MS,
} from '../src/sim/index.js';

function setup() {
  let time = 5000;
  const host = createMatchHost({ now: () => time });
  const join = (token) => {
    const client = { inbox: [], closed: false };
    const connection = host.connect({
      send: (text) => client.inbox.push(JSON.parse(text)),
      close: () => { client.closed = true; },
    });
    Object.assign(client, connection, {
      say: (message) => connection.receive(JSON.stringify(message)),
      last: (type) => client.inbox.filter((m) => m.t === type).at(-1),
      /** Every authoritative input pair received, by tick. */
      stream: () => client.inbox.filter((m) => m.t === 'ticks')
        .flatMap(({ n, i }) => Array.from({ length: i.length / 2 }, (_, k) => [n + k, i[2 * k], i[2 * k + 1]])),
    });
    client.say({ t: 'join', v: PROTOCOL_VERSION, name: 'Ann\u0000\n  of the very long name', token });
    return client;
  };
  const advance = (ms, stepMs = 4) => {
    for (let left = ms; left > 1e-9; left -= stepMs) {
      time += Math.min(stepMs, left);
      host.poll();
    }
  };
  return { host, join, advance, stall: (ms) => { time += ms; host.poll(); } };
}

function startMatch() {
  const all = setup();
  const a = all.join();
  const b = all.join();
  const input = (client, n, ...bytes) => client.say({ t: 'input', g: all.host.timeline, n, b: bytes });
  return { ...all, a, b, input };
}

test('a match starts when both seats fill, and a third client gets full', () => {
  const { host, join } = setup();
  const a = join();
  assert.equal(a.last('sync').mode, 'waiting');
  assert.equal(host.state, null);
  const b = join();
  assert.equal(host.mode, 'running');
  assert.deepEqual([a.last('hi').seat, b.last('hi').seat], [0, 1]);
  assert.notEqual(a.last('hi').token, b.last('hi').token);
  assert.equal(hashState(deserializeState(b.last('sync').state)), hashState(createMatch()));
  const c = join();
  assert.equal(c.last('full').t, 'full');
  assert.equal(c.closed, true);
  c.disconnect();
  assert.equal(host.mode, 'running');
});

test('the clock does not drift, whatever the polling rhythm', () => {
  for (const rhythm of [1, 4, 7.3, 16, 45]) {
    const { host, advance } = startMatch();
    advance(START_DELAY_MS + 8000 + 1, rhythm);
    assert.ok(Math.abs(host.state.tick - 481) <= 1, `${host.state.tick} at ${rhythm}`);
  }
});

test('a stalled host drops the lost time and starts a new timeline', () => {
  const { host, a, advance, stall } = startMatch();
  advance(1000);
  const { tick } = host.state;
  const g = host.timeline;
  stall(60_000);
  assert.ok(host.state.tick - tick <= 1);
  assert.equal(host.timeline, g + 1);
  assert.equal(a.last('sync').g, g + 1);
});

test('inputs apply on their tick, repeat when missing, and are dropped when late or too early', () => {
  const { host, a, advance, input } = startMatch();
  const g = host.timeline;
  input(a, 3, INPUT.UP, INPUT.LEFT);
  input(a, 3, INPUT.DOWN); // the first input for a tick stands
  input(a, 8, INPUT.RIGHT);
  a.say({ t: 'input', g: g - 1, n: 5, b: [INPUT.FIRE] }); // from before the timeline
  input(a, MAX_FUTURE_TICKS + 1, INPUT.FIRE);
  advance(START_DELAY_MS + 10 * TICK_MS + 1);
  input(a, 9, INPUT.FIRE); // too late: tick 9 has run
  advance(110 * TICK_MS);
  const own = a.stream().map(([, first]) => first);
  assert.deepEqual(own.slice(0, 12), [0, 0, 0, 1, 4, 4, 4, 4, 8, 8, 8, 8]);
  assert.ok(own.every((value) => value !== INPUT.FIRE));
  assert.ok(own.length > MAX_FUTURE_TICKS + 5);
});

test('the broadcast reproduces the host exactly and its hashes agree', () => {
  const { host, a, b, advance, input } = startMatch();
  for (let n = 0; n < 1500; n += 5) {
    input(a, n, 17, 24, 5, 9, 16);
    input(b, n, 20, 6, 16, 16, 10);
    advance(5 * TICK_MS);
  }
  advance(START_DELAY_MS + 50);
  const replica = createMatch();
  const hashes = new Map(b.inbox.filter((m) => m.h).map((m) => m.h));
  let checked = 0;
  for (const [tick, first, second] of b.stream()) {
    assert.equal(tick, replica.tick);
    step(replica, [first, second]);
    if (hashes.has(replica.tick)) {
      checked++;
      assert.equal(hashes.get(replica.tick), hashState(replica));
    }
  }
  assert.ok(checked > 40);
  assert.ok(replica.round > 1);
  assert.ok(host.state.tick - replica.tick < 2);
});

test('each client learns how early its inputs arrive', () => {
  const { a, b, advance, input } = startMatch();
  advance(START_DELAY_MS + 1);
  input(a, 10, 0);
  advance(5 * TICK_MS);
  input(b, 2, 0);
  advance(5 * TICK_MS);
  const [tick, margin] = a.inbox.find((m) => m.m).m;
  assert.equal(tick, 10);
  assert.ok(Math.abs(margin - 10 * TICK_MS) < 5, `${margin}`);
  assert.ok(b.inbox.find((m) => m.m).m[1] < 0);
});

test('malformed messages change nothing and never throw', () => {
  const { host, advance, join, a } = startMatch();
  const g = host.timeline;
  const bad = [
    '', '{', 'null', '[]', '7', '"join"', '{}', '{"t":5}', '{"t":"nope"}', '{"t":"__proto__"}',
    '{"t":"constructor"}', '{"t":"toString"}', '{"t":"join","v":3,"token":7}', '{"t":"join","v":3,"token":"x"}', '{"t":"join"}', '{"t":"join","v":3,"name":5}',
    '{"t":"ping"}', '{"t":"ping","c":"1"}', '{"t":"ping","c":1e999}', 'x'.repeat(5000), '['.repeat(900),
    ...[
      { n: 1 }, { n: 1, b: [] }, { n: 1, b: 'abc' }, { n: -1, b: [1] }, { n: 1.5, b: [1] },
      { n: 1, b: [65536] }, { n: 1, b: [-1] }, { n: 1, b: [null] }, { n: 1, b: [1.5] }, { n: '1', b: [1] },
      { n: 1, b: Array(33).fill(0) }, { n: 1, b: { length: 1, 0: 1 } }, { n: 2 ** 60, b: [1] },
    ].map((fields) => JSON.stringify({ t: 'input', g, ...fields })),
  ];
  for (const text of [...bad, null, undefined, Buffer.from('{}')]) assert.equal(parseClientMessage(text), null, String(text));
  for (const text of bad.slice(0, 15)) a.receive(text);
  a.say({ t: 'join', v: PROTOCOL_VERSION }); // already seated
  a.say({ t: 'rematch' }); // not over
  advance(1000);
  assert.equal(host.mode, 'running');
  assert.equal(a.closed, false);
  const stranger = join('f'.repeat(32));
  for (const text of bad) stranger.receive(text);
  assert.equal(stranger.closed, true);
  for (let i = 0; i < 700; i++) a.say({ t: 'ping', c: 1 });
  assert.equal(a.closed, true, 'a flood is cut off');
});

test('the full state is sent on request, but not more than once a second', () => {
  const { host, a, advance } = startMatch();
  advance(1000);
  const states = () => a.inbox.filter((m) => m.state).length;
  assert.equal(states(), 1);
  for (let i = 0; i < 5; i++) a.say({ t: 'desync' });
  assert.equal(states(), 2);
  assert.equal(hashState(deserializeState(a.last('sync').state)), hashState(host.state));
  advance(1001);
  a.say({ t: 'desync' });
  assert.equal(states(), 3);
});

test('a drop pauses; the token resumes the exact state after a shared delay', () => {
  const { host, a, b, join, advance, input } = startMatch();
  input(a, 125, ...Array(20).fill(INPUT.RIGHT));
  advance(START_DELAY_MS + 2300);
  b.disconnect();
  const frozen = hashState(host.state);
  assert.equal(a.last('sync').mode, 'paused');
  assert.equal(a.last('sync').hold, SEAT_HOLD_MS);
  assert.equal(join().last('full').t, 'full', 'the seat is held');
  advance(10_000);
  assert.equal(hashState(host.state), frozen);
  const back = join(b.last('hi').token);
  assert.equal(back.last('hi').seat, 1);
  assert.equal(hashState(deserializeState(back.last('sync').state)), frozen);
  for (const client of [a, back]) assert.equal(client.last('sync').in, RESUME_DELAY_MS);
  advance(RESUME_DELAY_MS - 5);
  assert.equal(hashState(host.state), frozen);
  advance(100);
  assert.ok(host.state.tick > a.last('sync').tick);
});

test('an expired seat frees up and the next match is new', () => {
  const { host, a, b, join, advance } = startMatch();
  advance(3000);
  b.disconnect();
  advance(SEAT_HOLD_MS - 10);
  assert.equal(host.mode, 'paused');
  advance(20);
  assert.equal(host.mode, 'waiting');
  assert.equal(a.last('sync').note, 'expired');
  const late = join(b.last('hi').token); // the old token is worth nothing now
  assert.notEqual(late.last('hi').token, b.last('hi').token);
  assert.equal(host.mode, 'running');
  assert.equal(host.state.tick, 0);
});

test('both dropping: either can return, and expiry clears the match', () => {
  const { host, a, b, join, advance } = startMatch();
  advance(3000);
  a.disconnect();
  advance(5000);
  b.disconnect();
  const back = join(a.last('hi').token);
  assert.equal(back.last('sync').mode, 'paused');
  assert.ok(back.last('sync').state);
  back.disconnect();
  advance(SEAT_HOLD_MS + 10);
  assert.equal(host.mode, 'waiting');
  const c = join();
  assert.equal(c.last('hi').seat, 0);
  assert.equal(c.last('sync').mode, 'waiting');
});

test('leaving frees the seat at once', () => {
  const { host, a, b, join } = startMatch();
  a.say({ t: 'leave' });
  assert.equal(b.last('sync').note, 'left');
  assert.equal(host.state, null);
  const c = join();
  assert.equal(c.last('hi').seat, 0);
  a.disconnect(); // the old socket closing later must not touch the new owner
  assert.equal(host.mode, 'running');
});

test('a reused token replaces the old connection', () => {
  const { host, a, b, join, advance } = startMatch();
  advance(3000);
  const copy = join(a.last('hi').token);
  assert.equal(a.last('bye').why, 'replaced');
  assert.equal(a.closed, true);
  a.disconnect();
  assert.equal(host.mode, 'running');
  assert.equal(copy.last('hi').seat, 0);
  assert.equal(b.last('sync').resume, true);
});

test('an idle player lets go of the keys', () => {
  const { a, advance, input } = startMatch();
  input(a, 0, encodeInput(INPUT.RIGHT, 300));
  advance(START_DELAY_MS + 200);
  assert.equal(a.stream().at(-1)[1], encodeInput(INPUT.RIGHT, 300));
  a.say({ t: 'idle' });
  advance(100);
  assert.equal(a.stream().at(-1)[1], encodeInput(0, 300), 'the aim stays');
});

test('a rematch needs both votes, once the match is over', () => {
  const { host, a, b, advance, input } = startMatch();
  // Player 0 walks around the walls to a player who never moves, and shoots.
  const path = [[80, 200], [600, 200], [600, 228], [700, 228], [700, 200], [880, 200]];
  let n = 0;
  let next = 0;
  const hunt = (state) => {
    if (state.phase !== 'playing') {
      next = 0;
      return 0;
    }
    const { x, y } = state.players[0];
    while (next < path.length && x === path[next][0] * SCALE && y === path[next][1] * SCALE) next++;
    if (next === path.length) return encodeInput(INPUT.DOWN | INPUT.FIRE, AIM_STEPS / 4);
    const [toX, toY] = path[next].map((value) => value * SCALE);
    if (x !== toX) return x < toX ? INPUT.RIGHT : INPUT.LEFT;
    return y < toY ? INPUT.DOWN : INPUT.UP;
  };
  while (host.mode === 'running' && n < 12_000) {
    n = host.state.tick;
    input(a, n, hunt(host.state));
    advance(TICK_MS);
  }
  assert.equal(host.mode, 'over', JSON.stringify(host.state.scores));
  assert.equal(host.state.winner, 0);
  const last = a.inbox.filter((m) => m.t === 'ticks').at(-1);
  assert.deepEqual(last.h, [host.state.tick, hashState(host.state)]);
  a.say({ t: 'rematch' });
  a.say({ t: 'rematch' });
  assert.deepEqual(b.last('sync').votes, [true, false]);
  assert.equal(host.mode, 'over');
  b.say({ t: 'rematch' });
  assert.equal(host.mode, 'running');
  assert.equal(host.state.tick, 0);
  assert.deepEqual(b.last('sync').votes, [false, false]);
});

test('a kicked client loses its seat at once and is not heard again', () => {
  for (const abuse of [
    (client) => { for (let i = 0; i < 700; i++) client.say({ t: 'ping', c: 1 }); },
    (client) => { for (let i = 0; i < 30; i++) client.receive('{'); },
  ]) {
    const { host, a, b } = startMatch();
    abuse(a);
    assert.equal(a.closed, true);
    assert.equal(host.mode, 'waiting');
    assert.equal(b.last('sync').note, 'left');
    a.say({ t: 'join', v: PROTOCOL_VERSION });
    a.disconnect();
    assert.equal(host.mode, 'waiting');
  }
});

test('a connection that left cannot join again', () => {
  const { host, a, b, join } = startMatch();
  a.say({ t: 'leave' });
  a.say({ t: 'join', v: PROTOCOL_VERSION });
  assert.equal(host.mode, 'waiting');
  assert.equal(b.last('sync').mode, 'waiting');
  join();
  assert.equal(host.mode, 'running');
});

test('coming back briefly, or taking over again and again, cannot stall a match', () => {
  for (const absence of [19_000, 1000, 0]) {
    const { host, a, join, advance } = startMatch();
    const { token } = a.last('hi');
    advance(3000);
    let current = a;
    let returns = 0;
    let paused = 0;
    while (host.match === 1 && host.state && returns < 100) {
      if (absence > 0) current.disconnect();
      advance(absence, 50);
      paused += absence;
      if (host.mode === 'waiting') break;
      current = join(token);
      returns++;
      advance(100);
    }
    assert.ok(returns >= 1 && returns <= 25, `${returns} returns after ${absence} ms`);
    assert.ok(paused <= SEAT_HOLD_MS * 2);
  }
});

test('an honest second drop still gets time', () => {
  const { a, b, join, advance } = startMatch();
  advance(3000);
  b.disconnect();
  advance(12_000);
  const back = join(b.last('hi').token);
  advance(5000);
  back.disconnect();
  assert.ok(a.last('sync').hold >= 15_000, `${a.last('sync').hold}`);
});

test('a host that slept while a seat was held gives that time back', () => {
  const { host, a, b, join, advance, stall } = startMatch();
  advance(3000);
  a.disconnect();
  advance(1000);
  stall(3_600_000);
  assert.equal(host.mode, 'paused');
  advance(SEAT_HOLD_MS - 1100);
  assert.equal(host.mode, 'paused');
  join(a.last('hi').token);
  assert.equal(host.mode, 'running');
  assert.equal(b.last('sync').resume, true);
});

test('either player can add AI, from the next match on', () => {
  const { host, join, advance } = setup();
  const a = join();
  a.say({ t: 'setup', bots: 2, level: 'hard' });
  assert.deepEqual([a.last('sync').bots, a.last('sync').level], [2, 'hard']);
  for (const wrong of [{ bots: 3, level: 'hard' }, { bots: -1, level: 'hard' }, { bots: 1, level: 'constructor' }, { bots: 1 }]) {
    assert.equal(parseClientMessage(JSON.stringify({ t: 'setup', ...wrong })), null);
  }
  const b = join();
  assert.equal(host.state.players.length, 4);
  assert.equal(host.state.humans, 2);
  advance(START_DELAY_MS + 6000);
  assert.ok(host.state.current.slice(2).every((inputs) => new Set(inputs).size > 5), 'the AI plays');
  const { tick } = host.state;
  b.say({ t: 'setup', bots: 0, level: 'easy' });
  assert.equal(a.last('sync').bots, 0);
  advance(100);
  assert.equal(host.state.players.length, 4, 'the match goes on as it was');
  assert.ok(host.state.tick > tick);
});

test('names are cleaned and shared, and other versions are turned away', () => {
  const { host, join } = setup();
  const a = join();
  assert.deepEqual(a.last('sync').names, ['Ann of the very', null]);
  assert.equal(host.people, 1);
  const inbox = [];
  let closed = false;
  const old = host.connect({ send: (text) => inbox.push(JSON.parse(text)), close: () => { closed = true; } });
  old.receive(JSON.stringify({ t: 'join', v: PROTOCOL_VERSION - 1 }));
  assert.equal(inbox.at(-1).why, 'version');
  assert.ok(closed);
  assert.equal(host.people, 1);
});

test('closing the host tells everyone', () => {
  const { host, a, b } = startMatch();
  host.close();
  for (const client of [a, b]) {
    assert.equal(client.last('bye').why, 'closed');
    assert.ok(client.closed);
  }
});
