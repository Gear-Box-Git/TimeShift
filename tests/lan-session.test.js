// Two real client sessions and a real host in virtual time, over an in-memory
// network with latency and jitter. Minutes of play take about a second.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createMatchHost } from '../server/match-host.js';
import { createLanSession } from '../src/net/lan-session.js';
import { MAX_PREDICTED_TICKS } from '../src/net/predictor.js';
import { createMatch, INPUT, PHASE, step } from '../src/sim/index.js';
import {
  createBot, createMemorySocket, createPlayer, createRandom, installVirtualTime, percentile, snapshot, watchHost,
} from './lan-helpers.js';

const time = installVirtualTime();
after(() => time.restore());

const createStorage = () => {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); },
    removeItem: (key) => { items.delete(key); },
  };
};

function setup(t, { latency = 30, jitter = 20, seed = 1, bots = true, frameMs } = {}) {
  const matchHost = createMatchHost();
  const isAgreed = watchHost(matchHost);
  const poller = setInterval(() => matchHost.poll(), 4);
  const network = { latency, jitter, random: createRandom(seed) };
  const players = [];
  const add = (storage = createStorage()) => {
    const Socket = createMemorySocket(matchHost, network);
    const session = createLanSession({ url: 'ws://test/ws', storage, WebSocketImpl: Socket });
    const bot = bots ? createBot(createRandom(seed * 100 + players.length)) : () => 0;
    const player = createPlayer(session, { bot, frameMs });
    Object.assign(player, { storage, socket: () => Socket.instances.at(-1), sockets: Socket.instances });
    players.push(player);
    return player.start();
  };
  /** Adds two players, one after the other so that players[0] has seat 0. */
  const addTwo = () => {
    const pair = [add()];
    time.run(500);
    pair.push(add());
    return pair;
  };
  const assertAgreement = (sessions = players) => {
    for (const { session } of sessions) assert.ok(isAgreed(session));
  };
  t.after(() => {
    clearInterval(poller);
    for (const player of players) {
      player.stop();
      player.session.destroy();
    }
  });
  return { matchHost, network, add, addTwo, assertAgreement };
}

const kindOf = (player) => player.session.view().status.kind;
const count = (player, type) => player.events.filter((event) => event.type === type).length;

test('several rounds at 80 ms round trip: everyone agrees, nothing is late, motion is smooth', (t) => {
  for (const seed of [1, 2, 3]) {
    const { matchHost, add, addTwo, assertAgreement } = setup(t, { seed });
    const players = addTwo();
    const rounds = new Set();
    for (let second = 0; second < 50; second++) {
      time.run(1000);
      assertAgreement();
      rounds.add(matchHost.state.round);
    }
    assert.ok(rounds.size >= 3, `${rounds.size} rounds`);
    assert.ok(matchHost.state.recordings[0].length >= 2);
    players.forEach((player, me) => {
      const { corrections } = player.session.inspect();
      assert.equal(corrections, 0);
      assert.equal(player.phantomKills, 0);
      assert.ok(player.session.view().status.latencyMs >= 60);
      assert.ok(Math.max(...player.ahead) <= MAX_PREDICTED_TICKS);
      const own = player.jumps.map((moved) => moved[me]);
      const other = player.jumps.map((moved) => moved[1 - me]);
      assert.ok(percentile(own, 0.99) < 6, `own ${percentile(own, 0.99)}`);
      assert.ok(percentile(other, 0.99) < 20, `other ${percentile(other, 0.99)}`);
    });
  }
});

test('events arrive exactly once, and own shots arrive before the host confirms them', (t) => {
  const { matchHost, add } = setup(t, { seed: 5 });
  const a = add();
  const stream = [];
  // Read the authoritative inputs off the wire and replay them for reference.
  time.run(200);
  const socket = a.socket();
  const { onmessage } = socket;
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.t === 'ticks') stream.push(...message.i);
    onmessage(event);
  };
  const b = add();
  let early = 0;
  const drain = a.session.drainEvents;
  a.session.drainEvents = () => {
    const events = drain();
    const { confirmed } = a.session.inspect();
    if (events.some((e) => e.type === 'fire' && e.owner === 0 && e.ghostRound === null)
      && a.session.inspect().aheadTicks > 3 && confirmed.phase === PHASE.PLAYING) early++;
    return events;
  };
  while (matchHost.mode !== 'over' && matchHost.state?.round !== 6) time.run(500);
  a.bot = b.bot = () => 0;
  time.run(3000);

  const reference = createMatch();
  const expected = [];
  for (let k = 0; k < stream.length; k += 2) expected.push(...step(reference, [stream[k], stream[k + 1]]));
  const pick = (events, types) => events.filter((e) => types.includes(e.type)).map((e) => JSON.stringify(e));
  const vital = ['roundStart', 'roundOver', 'arenaReset', 'eliminated', 'matchOver'];
  assert.ok(stream.length / 2 > 2000);
  assert.ok(early > 20);
  [a, b].forEach((player, me) => {
    assert.deepEqual(pick(player.events, vital), pick(expected, vital));
    const shots = (owner, events) => pick(events.filter((e) => e.owner === owner && e.ghostRound === null), ['fire']);
    assert.deepEqual(shots(1 - me, player.events), shots(1 - me, expected));
    // Our own shots play at once, so one may slip out in the instant before we
    // learn that we were hit. Otherwise they match one for one.
    const extra = shots(me, player.events);
    for (const shot of shots(me, expected)) {
      const index = extra.indexOf(shot);
      assert.ok(index >= 0, `missing ${shot}`);
      extra.splice(index, 1);
    }
    const deaths = expected.filter((e) => e.type === 'eliminated' && e.victim === me).length;
    assert.ok(extra.length <= deaths, `${extra.length} extra shots, ${deaths} deaths`);
  });
});

test('matches run to the end, and a rematch starts afresh', (t) => {
  const { matchHost, addTwo, assertAgreement } = setup(t, { seed: 8 });
  const players = addTwo();
  time.run(1000);
  players[0].session.rematch(); // too soon: ignored
  while (matchHost.mode !== 'over' && time.now() < 1e7) time.run(1000);
  time.run(300);
  for (const player of players) {
    assert.equal(kindOf(player), 'playing');
    assert.equal(player.session.view().state.phase, PHASE.MATCH_OVER);
    assert.equal(player.session.view().state.winner, matchHost.state.winner);
    assert.equal(count(player, 'matchOver'), 1);
    assert.equal(player.phantomKills, 0);
  }
  players[0].session.rematch();
  time.run(300);
  assert.deepEqual(players[1].session.view().status.rematchVotes, [true, false]);
  players[1].session.rematch();
  time.run(4000);
  assert.equal(matchHost.match, 2);
  assert.equal(matchHost.state.round, 1);
  assert.deepEqual(players[1].session.view().status.rematchVotes, [false, false]);
  assertAgreement();
  assert.equal(count(players[0], 'roundStart'), matchHost.state.round + players[0].events
    .slice(0, players[0].events.findIndex((e) => e.type === 'matchOver')).filter((e) => e.type === 'roundStart').length);
});

test('a drop mid-round pauses, reconnects by itself and goes on from the same state', (t) => {
  const { matchHost, network, addTwo, assertAgreement } = setup(t, { seed: 4 });
  const players = addTwo();
  time.run(20_000);
  network.down = true;
  players[1].socket().drop();
  time.run(3000);
  const frozen = snapshot(matchHost.state);
  assert.equal(kindOf(players[0]), 'paused');
  assert.match(players[0].session.view().status.message, /1[678] s/);
  assert.equal(kindOf(players[1]), 'reconnecting');
  assert.ok(players[1].session.view().state, 'the arena stays visible');
  assert.deepEqual(snapshot(players[0].session.inspect().confirmed), frozen);
  network.down = false;
  while (matchHost.mode === 'paused') time.run(50);
  assert.deepEqual(snapshot(matchHost.state), frozen);
  time.run(500);
  for (const player of players) {
    assert.equal(kindOf(player), 'resuming');
    assert.match(player.session.view().status.message, /Resuming in \d/);
  }
  time.run(10_000);
  assert.deepEqual(players.map(kindOf), ['playing', 'playing']);
  assert.deepEqual(players[1].session.view().you, 1);
  assertAgreement();
  for (const player of players) assert.equal(player.session.inspect().corrections, 0);
});

test('a silent connection is noticed by the client', (t) => {
  const { matchHost, addTwo, assertAgreement } = setup(t);
  const players = addTwo();
  time.run(5000);
  players[1].socket().cut = true;
  time.run(4000);
  // The host saw the token again and moved the seat to the new socket.
  assert.equal(players[1].sockets.length, 2);
  time.run(5000);
  assert.equal(matchHost.mode, 'running');
  assertAgreement();
});

test('an expired seat sends the remaining player back to waiting, then a new match', (t) => {
  const { matchHost, network, addTwo, assertAgreement } = setup(t);
  const players = addTwo();
  time.run(5000);
  network.down = true;
  players[1].socket().drop();
  players[1].stop();
  time.run(20_500);
  assert.equal(kindOf(players[0]), 'waiting');
  assert.match(players[0].session.view().status.message, /did not come back/);
  assert.equal(players[0].session.view().state, null);
  network.down = false;
  time.run(10_000); // the lost player finds the seat free and joins as a new opponent
  players[1].start();
  time.run(500);
  assert.equal(matchHost.match, 2);
  assertAgreement();
});

test('leaving frees the seat; the third player is refused until then', (t) => {
  const { add, addTwo } = setup(t);
  const players = addTwo();
  time.run(3000);
  const third = add();
  time.run(500);
  assert.equal(kindOf(third), 'full');
  players[0].stop();
  players[0].session.destroy();
  time.run(200);
  assert.equal(kindOf(players[1]), 'waiting');
  assert.match(players[1].session.view().status.message, /left/);
  const fourth = add();
  time.run(1500);
  assert.deepEqual([kindOf(players[1]), kindOf(fourth)], ['playing', 'playing']);
});

test('a duplicated tab takes over and the old one gives up for good', (t) => {
  const { matchHost, add, addTwo, assertAgreement } = setup(t);
  const players = addTwo();
  time.run(5000);
  const copy = add(players[0].storage);
  time.run(20_000);
  assert.equal(kindOf(players[0]), 'ended');
  assert.equal(players[0].sockets.length, 1);
  players[0].session.destroy();
  assert.ok(copy.storage.getItem('timeshift.lan.token'), 'the copy keeps its token');
  time.run(1000);
  assert.equal(kindOf(copy), 'playing');
  assert.equal(matchHost.match, 1);
  assertAgreement([copy, players[1]]);
});

test('a hidden tab lets go of its keys, costs the opponent nothing, and catches up', (t) => {
  const { matchHost, addTwo, assertAgreement } = setup(t, { bots: false });
  const players = addTwo();
  players[0].bot = () => INPUT.RIGHT;
  time.run(3500);
  players[0].stop();
  time.run(500);
  const used = () => matchHost.state.current[0][matchHost.state.phaseTick - 1];
  assert.equal(matchHost.state.phase, PHASE.PLAYING);
  assert.equal(used(), 0);
  time.run(20_000);
  assert.equal(matchHost.mode, 'running');
  assert.equal(kindOf(players[1]), 'playing');
  assert.equal(matchHost.state.round, 2);
  players[0].start();
  time.run(300);
  assert.equal(matchHost.state.phase, PHASE.PLAYING);
  assert.equal(used(), INPUT.RIGHT);
  assert.ok(players[0].session.inspect().aheadTicks < 15);
  assert.equal(count(players[0], 'roundStart'), 2);
  assertAgreement();
});

test('a wrong confirmed state is detected and repaired', (t) => {
  const { addTwo, assertAgreement } = setup(t);
  const players = addTwo();
  time.run(5000);
  players[0].session.inspect().confirmed.players[1].x += 5;
  time.run(3000);
  assert.ok(players[0].session.inspect().corrections >= 1);
  assertAgreement();
});

test('latency spikes cost a few inputs, then the lead adapts and falls back', (t) => {
  const { network, addTwo, assertAgreement } = setup(t, { latency: 5, jitter: 2 });
  const players = addTwo();
  time.run(5000);
  const calm = players[0].session.inspect().aheadTicks;
  network.latency = 100;
  time.run(3000);
  const { late } = players[0].session.inspect();
  assert.ok(late > 0);
  time.run(3000);
  assert.equal(players[0].session.inspect().late, late, 'no more late inputs once adapted');
  assert.ok(players[0].session.inspect().aheadTicks > calm + 8);
  network.latency = 5;
  time.run(8000);
  assert.ok(players[0].session.inspect().aheadTicks <= calm + 2);
  assertAgreement();
});

test('uneven and slow frame rates work', (t) => {
  for (const frameMs of [7, 33, 50]) {
    const { addTwo, assertAgreement } = setup(t, { frameMs, seed: frameMs });
    const players = addTwo();
    time.run(16_000);
    for (const player of players) {
      const { late, measured, corrections } = player.session.inspect();
      assert.ok(late <= measured * 0.02, `${late} of ${measured} late at ${frameMs}`);
      assert.equal(corrections, 0);
    }
    assertAgreement();
  }
});

test('an unreachable host ends the session, and hostile storage is harmless', (t) => {
  const { network, add } = setup(t);
  network.down = true;
  const lost = add(null);
  time.run(5000);
  assert.equal(kindOf(lost), 'connecting');
  time.run(15_000);
  assert.equal(kindOf(lost), 'ended');
  network.down = false;
  const refuse = () => { throw new Error('denied'); };
  const player = add({ getItem: refuse, setItem: refuse, removeItem: refuse });
  time.run(500);
  assert.equal(kindOf(player), 'waiting');
  assert.deepEqual(player.session.view().status.rematchVotes, [false, false]);
});

test('leaving while cut off keeps the token, so the player can come back', (t) => {
  const { matchHost, network, add, addTwo, assertAgreement } = setup(t);
  const [a, b] = addTwo();
  time.run(3000);
  network.down = true;
  a.socket().drop();
  time.run(500);
  a.stop();
  a.session.destroy();
  network.down = false;
  time.run(500);
  const again = add(a.storage);
  time.run(4000);
  assert.deepEqual([kindOf(again), kindOf(b)], ['playing', 'playing']);
  assert.equal(matchHost.match, 1);
  assertAgreement([again, b]);
  again.session.destroy();
  assert.equal(a.storage.getItem('timeshift.lan.token'), null, 'a heard leave clears it');
});

// A spike longer than the key press loses the shot itself: every tick it covers has run.
test('a latency spike never doubles or loses the sound of our own shot', (t) => {
  for (const spike of [0, 100, 150, 200, 250, 300]) {
    const { matchHost, network, addTwo } = setup(t, { latency: 20, jitter: 0, bots: false });
    const [a, b] = addTwo();
    time.run(3500);
    assert.equal(matchHost.state.phase, PHASE.PLAYING);
    a.bot = () => INPUT.FIRE;
    network.latency = 20 + spike;
    time.run(80);
    network.latency = 20;
    time.run(300);
    a.bot = () => 0;
    time.run(1500);
    assert.ok(count(b, 'fire') > 0);
    assert.equal(count(a, 'fire'), count(b, 'fire'), `after a spike of ${spike} ms`);
  }
});

test('AI players join a LAN match, and both clients follow the host exactly', (t) => {
  const { matchHost, add, assertAgreement } = setup(t, { seed: 11 });
  const a = add();
  time.run(500);
  a.session.configure({ bots: 2, level: 'normal' });
  time.run(500);
  assert.deepEqual(a.session.view().status.setup, { bots: 2, level: 'normal' });
  const b = add();
  time.run(1000);
  for (let i = 0; i < 30 && matchHost.mode !== 'over'; i++) {
    time.run(1000);
    if (i === 5) b.session.configure({ bots: 1, level: 'easy' }); // must not disturb this match
    assertAgreement();
  }
  assert.equal(matchHost.state.players.length, 4);
  assert.ok(matchHost.state.round > 1);
  for (const player of [a, b]) {
    assert.equal(player.session.inspect().corrections, 0);
    assert.equal(player.phantomKills, 0);
  }
});
