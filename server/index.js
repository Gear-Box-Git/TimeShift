// The LAN host: serves the game's files and runs the match over WebSocket.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createMatchHost } from './match-host.js';
import { MAX_MESSAGE_BYTES } from '../src/net/protocol.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};
const POLL_MS = 4;
const PING_MS = 500;
const SILENCE_LIMIT_MS = 2500;
const JOIN_LIMIT_MS = 5000;
const CLOSE_GRACE_MS = 1000;
// Sockets without a seat. The oldest makes room for the newest, so idle ones
// cannot keep a dropped player out.
const MAX_STRANGERS_PER_ADDRESS = 16;
const MAX_STRANGERS = 64;
const MAX_BUFFERED_BYTES = 1 << 20;

function lanAddresses(port) {
  return Object.values(networkInterfaces()).flat()
    .filter((entry) => entry.family === 'IPv4' && !entry.internal)
    .map((entry) => `http://${entry.address}:${port}`);
}

/** The file a request may read, or null. Only the game's own files are public. */
async function resolveFile(url) {
  let name;
  try {
    name = decodeURIComponent(url.split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
  if (name === '/') name = '/index.html';
  if (/[\0\\]/.test(name) || name.split('/').some((part) => part.startsWith('.'))) return null;
  if (name !== '/index.html' && name !== '/style.css' && !name.startsWith('/src/')) return null;
  if (!MIME_TYPES[path.extname(name)]) return null;
  try {
    const root = await realpath(ROOT);
    const file = await realpath(path.join(root, name));
    if (!file.startsWith(root + path.sep)) return null;
    const info = await stat(file);
    return info.isFile() ? { file, size: info.size } : null;
  } catch {
    return null;
  }
}

async function serve(request, response, port) {
  const reply = (status, text) => {
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
    response.end(text);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, 'Method not allowed');
  if (request.url.split('?', 1)[0] === '/api/info') {
    response.writeHead(200, { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-cache' });
    response.end(JSON.stringify({ addresses: lanAddresses(port) }));
    return undefined;
  }
  const found = await resolveFile(request.url);
  if (!found) return reply(404, 'Not found');
  response.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(found.file)],
    'Content-Length': found.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') return response.end();
  return pipeline(createReadStream(found.file), response, () => {}); // closes both on failure
}

/** Browsers always send Origin, so another site's page cannot take a seat. */
function isSameOrigin({ origin, host }) {
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === new URL(`http://${host}`).host;
  } catch {
    return false;
  }
}

function attach(socket, address, matchHost, strangers) {
  const connection = matchHost.connect({
    send(text) {
      if (socket.readyState !== socket.OPEN) return;
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) socket.terminate();
      else socket.send(text);
    },
    close() {
      socket.close();
      setTimeout(() => socket.terminate(), CLOSE_GRACE_MS).unref(); // it may ignore the close
    },
  });
  strangers.set(socket, address);
  const openedAt = performance.now();
  let heardAt = openedAt;
  let beatAt = openedAt;
  const heartbeat = setInterval(() => {
    const time = performance.now();
    // A late beat means this machine slept. What the client sent meanwhile is
    // still unread, so its silence proves nothing yet.
    if (time - beatAt > PING_MS * 2) heardAt = time;
    beatAt = time;
    const stranger = !connection.seated && time - openedAt > JOIN_LIMIT_MS;
    if (stranger || time - heardAt > SILENCE_LIMIT_MS) socket.terminate();
    else if (socket.readyState === socket.OPEN) socket.ping();
  }, PING_MS);
  socket.on('pong', () => { heardAt = performance.now(); });
  socket.on('message', (data, isBinary) => {
    heardAt = performance.now();
    connection.receive(isBinary ? null : data.toString());
    if (connection.seated) strangers.delete(socket);
    else if (!strangers.has(socket)) strangers.set(socket, address);
  });
  socket.on('error', () => {}); // always followed by close
  socket.on('close', () => {
    clearInterval(heartbeat);
    strangers.delete(socket);
    connection.disconnect();
  });
}

/** Starts the host. Resolves to { port, close, matchHost }; rejects if it cannot listen. */
export async function startServer({ port = 3000, hostname = '0.0.0.0', matchHost = createMatchHost() } = {}) {
  const server = createServer((request, response) => {
    serve(request, response, server.address()?.port).catch(() => response.destroy());
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });

  const strangers = new Map(); // socket -> address, oldest first
  function makeRoom(address) {
    const sameAddress = [...strangers.keys()].filter((socket) => strangers.get(socket) === address);
    let oldest = null;
    if (sameAddress.length >= MAX_STRANGERS_PER_ADDRESS) [oldest] = sameAddress;
    else if (strangers.size >= MAX_STRANGERS) [oldest] = strangers.keys();
    if (!oldest) return;
    strangers.delete(oldest);
    oldest.terminate();
  }

  server.on('upgrade', (request, socket, head) => {
    const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.on('error', () => socket.destroy());
    if (request.url.split('?', 1)[0] !== '/ws') refuse('404 Not Found');
    else if (!isSameOrigin(request.headers)) refuse('403 Forbidden');
    else {
      const address = socket.remoteAddress;
      makeRoom(address);
      sockets.handleUpgrade(request, socket, head, (client) => attach(client, address, matchHost, strangers));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, hostname, resolve);
  });
  const timer = setInterval(() => matchHost.poll(), POLL_MS);

  return {
    port: server.address().port,
    matchHost,
    async close() {
      clearInterval(timer);
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
    },
  };
}

async function main() {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`PORT must be a number from 0 to 65535, not "${process.env.PORT}".`);
    process.exit(1);
  }
  try {
    const server = await startServer({ port });
    const addresses = lanAddresses(server.port);
    console.log('Time Shift is running.\n');
    console.log(`  On this computer:  http://localhost:${server.port}`);
    for (const address of addresses) console.log(`  On the network:    ${address}`);
    if (addresses.length === 0) console.log('  No network connection found, so only this computer can play.');
    console.log('\nBoth players open an address above and choose LAN. Press Ctrl+C to stop.');
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Is Time Shift already running?`);
      console.error('Stop the other program, or choose another port, for example: PORT=3001 npm start');
    } else {
      console.error(`Could not start the host: ${error.message}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  await main();
}
