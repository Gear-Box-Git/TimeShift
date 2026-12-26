// The real server and real WebSockets, in real time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startServer } from '../server/host.js';
import { createMatchHost } from '../server/match-host.js';
import { APP_ORIGIN, PROTOCOL_VERSION } from '../src/net/protocol.js';
import { createLanSession } from '../src/net/lan-session.js';
import { createBot, createLink, createPlayer, createRandom, snapshot, watchHost } from './lan-helpers.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(condition, what, limit = 8000) {
  const end = performance.now() + limit;
  while (!condition()) {
    if (performance.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(5);
  }
}

const JOIN = JSON.stringify({ t: 'join', v: PROTOCOL_VERSION });

/** WebSocket with added latency and jitter in both directions. */
function createSlowSocket(network) {
  return class SlowSocket {
    static instances = [];

    constructor(url) {
      SlowSocket.instances.push(this);
      this.up = createLink(network);
      this.down = createLink(network);
      this.socket = new WebSocket(url);
      this.socket.onopen = (event) => this.down(() => this.onopen?.(event));
      this.socket.onmessage = ({ data }) => this.down(() => this.onmessage?.({ data }));
      this.socket.onclose = (event) => this.down(() => this.onclose?.(event));
      this.socket.onerror = () => {};
    }

    get readyState() { return this.socket.readyState; }

    send(data) { this.up(() => { if (this.socket.readyState === 1) this.socket.send(data); }); }

    close() { this.up(() => this.socket.close()); }
  };
}

test('refuses other origins and oversized messages, and survives rubbish', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const open = (origin, path = '/ws') => new Promise((resolve) => {
    const socket = new WebSocket(`ws://localhost:${server.port}${path}`, { origin });
    socket.on('open', () => resolve(socket));
    socket.on('error', () => resolve(null));
  });
  for (const origin of ['http://evil.example', 'null', `http://localhost:${server.port}`, 'timeshift://other']) {
    assert.equal(await open(origin), null, origin);
  }
  assert.equal(await open(undefined, '/other'), null);
  const socket = await open(APP_ORIGIN);
  assert.ok(socket);
  socket.send('{oops');
  socket.send(Buffer.from([1, 2, 3]));
  const closed = new Promise((resolve) => { socket.on('close', resolve); });
  socket.send('x'.repeat(5000));
  assert.equal(await closed, 1009);
  assert.equal((await fetch(`http://localhost:${server.port}/`)).status, 426);
});

test('idle sockets cannot keep a dropped player out', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const open = () => new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://localhost:${server.port}/ws`);
    socket.on('open', () => resolve(socket));
    socket.on('error', reject);
  });
  const hello = (socket, token) => new Promise((resolve) => {
    socket.on('message', (data) => {
      const message = JSON.parse(data);
      if (message.t === 'hi') resolve(message);
    });
    socket.send(JSON.stringify({ t: 'join', v: PROTOCOL_VERSION, token }));
  });
  const a = await open();
  const { token } = await hello(a);
  await hello(await open());
  const idle = [];
  for (let i = 0; i < 40; i++) idle.push(await open());
  await until(() => idle.filter((socket) => socket.readyState === 1).length <= 16, 'the oldest being dropped');
  assert.equal(idle.at(-1).readyState, 1);
  assert.equal(server.matchHost.mode, 'running', 'seated players are never evicted');
  a.terminate();
  await until(() => server.matchHost.mode === 'paused', 'the pause');
  assert.equal((await hello(await open(), token)).token, token);
  assert.equal(server.matchHost.mode, 'running');
});

test('a client that ignores the close is cut off', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const socket = net.connect(server.port, 'localhost');
  socket.on('data', () => {});
  socket.on('error', () => {});
  const closed = new Promise((resolve) => { socket.on('close', () => resolve(performance.now())); });
  const say = (text) => {
    const body = Buffer.from(text);
    socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | body.length, 0, 0, 0, 0]), body])); // zero mask
  };
  socket.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  await sleep(100);
  say(JOIN);
  const kickedAt = performance.now();
  for (let i = 0; i < 30; i++) say('{');
  assert.ok(await closed - kickedAt < 2000);
});

test('a host that froze for three seconds keeps both players', async (t) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./host-process.js', import.meta.url))], {
  });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  await until(() => /localhost:\d+/.test(output), 'the host');
  const port = output.match(/localhost:(\d+)/)[1];
  const modes = [];
  const players = [0, 1].map(() => {
    const socket = new WebSocket(`ws://localhost:${port}/ws`);
    socket.on('open', () => socket.send(JOIN));
    socket.on('message', (data) => {
      const message = JSON.parse(data);
      if (message.t === 'sync') modes.push(message.mode);
    });
    return socket;
  });
  await until(() => modes.includes('running'), 'the match');
  await sleep(600);
  child.kill('SIGSTOP');
  await sleep(3000);
  child.kill('SIGCONT');
  await sleep(1000);
  assert.deepEqual(players.map((socket) => socket.readyState), [1, 1]);
  assert.ok(!modes.includes('paused'));
});

test('two players over real sockets with latency and jitter: rounds, a reconnect, a leave', async (t) => {
  const matchHost = createMatchHost({ seatHoldMs: 1500 });
  const isAgreed = watchHost(matchHost);
  const server = await startServer({ port: 0, matchHost });
  const players = [];
  t.after(async () => {
    for (const player of players) {
      player.stop();
      player.session.destroy();
    }
    await server.close();
  });
  const add = (seed) => {
    const Socket = createSlowSocket({ latency: 30, jitter: 20, random: createRandom(seed) });
    const session = createLanSession({ url: `ws://localhost:${server.port}/ws`, WebSocketImpl: Socket });
    const player = createPlayer(session, { bot: createBot(createRandom(seed + 9)) }).start();
    player.sockets = Socket.instances;
    players.push(player);
    return player;
  };
  const [a, b] = [add(1), add(2)];
  const agree = async () => {
    const waiting = new Set([a, b]);
    await until(() => {
      for (const player of waiting) if (isAgreed(player.session)) waiting.delete(player);
      return waiting.size === 0;
    }, 'agreement');
  };
  await until(() => matchHost.state?.phaseTick > 100 && matchHost.state.phase === 'playing', 'round 1');
  await agree();

  b.sockets.at(-1).socket.terminate();
  await until(() => matchHost.mode === 'paused', 'the pause');
  const frozen = snapshot(matchHost.state);
  await until(() => matchHost.mode === 'running', 'the reconnect');
  assert.deepEqual(snapshot(matchHost.state), frozen);
  await agree();

  await until(() => matchHost.state.round === 2 && matchHost.state.phase === 'playing', 'round 2', 20_000);
  await agree();
  assert.equal(matchHost.state.recordings[0].length, 1);
  for (const player of [a, b]) {
    const { corrections, late, measured } = player.session.inspect();
    assert.equal(corrections, 0);
    assert.equal(player.phantomKills, 0);
    t.diagnostic(`latency ${player.session.view().status.latencyMs} ms, ${late} of ${measured} input batches late`);
  }

  b.stop();
  b.session.destroy();
  await until(() => a.session.view().status.kind === 'waiting', 'the leave');
});
