// The LAN host: runs a match over WebSocket.
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createMatchHost } from './match-host.js';
import { APP_ORIGIN, MAX_MESSAGE_BYTES } from '../src/net/protocol.js';

const POLL_MS = 4;
const PING_MS = 500;
const SILENCE_LIMIT_MS = 2500;
const JOIN_LIMIT_MS = 5000;
const GOODBYE_MS = 150; // for the last messages to leave this machine
const CLOSE_GRACE_MS = 1000;
// Sockets without a seat. The oldest makes room for the newest, so idle ones
// cannot keep a dropped player out.
const MAX_STRANGERS_PER_ADDRESS = 16;
const MAX_STRANGERS = 64;
const MAX_BUFFERED_BYTES = 1 << 20;

/**
 * Browsers always send the page's origin, so a website cannot take a seat. The
 * game sends its own; programs that are not browsers send none.
 */
const isWelcome = ({ origin }) => origin === undefined || origin === APP_ORIGIN;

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
export async function startServer({ port = 0, hostname = '0.0.0.0', matchHost = createMatchHost() } = {}) {
  const server = createServer((request, response) => {
    response.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8', Upgrade: 'websocket' });
    response.end('This is a Time Shift match. Join it from the game.');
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
    else if (!isWelcome(request.headers)) refuse('403 Forbidden');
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
    /** Tells the players, then stops. */
    async close() {
      clearInterval(timer);
      matchHost.close();
      if (sockets.clients.size > 0) await sleep(GOODBYE_MS);
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
    },
  };
}
