// The real server and real WebSockets, in real time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { createMatchHost } from '../server/match-host.js';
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

function request(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    // http.request sends the path as written; fetch would tidy up the dots.
    const req = http.request({ port, path, ...options }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves the game and nothing else', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const script = await request(server.port, '/src/sim/index.js?v=1');
  assert.equal(script.status, 200);
  assert.match(script.headers['content-type'], /^text\/javascript/);
  assert.equal(script.headers['cache-control'], 'no-cache');
  assert.match(script.body, /export/);
  for (const path of [
    '/package.json', '/server/index.js', '/src/../package.json', '/src/%2e%2e/package.json',
    '/src/..%2fpackage.json', '/src/..%5cpackage.json', '/src/%00.js', '/src/%zz', '/src', '/src/',
    '/.git/config', '//etc/passwd', '/src/sim/none.js', '/docs/ARCHITECTURE.md',
  ]) assert.equal((await request(server.port, path)).status, 404, path);
  assert.equal((await request(server.port, '/', { method: 'POST' })).status, 405);
  const info = JSON.parse((await request(server.port, '/api/info')).body);
  assert.ok(Array.isArray(info.addresses));
  for (const address of info.addresses) assert.match(address, new RegExp(`^http://[\\d.]+:${server.port}$`));
});

test('refuses other origins and oversized messages, and survives rubbish', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const open = (origin, path = '/ws') => new Promise((resolve) => {
    const socket = new WebSocket(`ws://localhost:${server.port}${path}`, { origin });
    socket.on('open', () => resolve(socket));
    socket.on('error', () => resolve(null));
  });
  for (const origin of ['http://evil.example', 'null', `http://localhost:${server.port + 1}`]) {
    assert.equal(await open(origin), null, origin);
  }
  assert.equal(await open(undefined, '/other'), null);
  const socket = await open(`http://localhost:${server.port}`);
  assert.ok(socket);
  socket.send('{oops');
  socket.send(Buffer.from([1, 2, 3]));
  const closed = new Promise((resolve) => { socket.on('close', resolve); });
  socket.send('x'.repeat(5000));
  assert.equal(await closed, 1009);
  assert.equal((await request(server.port, '/api/info')).status, 200);
});

test('says so when the port is taken', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.js', import.meta.url))], {
    env: { ...process.env, PORT: String(server.port) },
  });
  let output = '';
  child.stderr.on('data', (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => { child.on('close', resolve); });
  assert.equal(code, 1);
  assert.match(output, new RegExp(`Port ${server.port} is already in use`));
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
