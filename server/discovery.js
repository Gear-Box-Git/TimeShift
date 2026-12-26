// Finding matches on the local network. A player who is looking broadcasts a
// question over UDP every second; every host answers it directly. Only hosts
// listen on a fixed port, so only they need permission from a firewall.
import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { cleanName, DEFAULT_PORT, PROTOCOL_VERSION } from '../src/net/protocol.js';

const GAME = 'time-shift';
const ASK_MS = 1000;
const FORGET_MS = 3500; // a match that stopped answering leaves the list
const MAX_PACKET_BYTES = 512;
const MAX_GAMES = 50;

const localIPv4 = () => Object.values(networkInterfaces()).flat()
  .filter((entry) => entry.family === 'IPv4' && !entry.internal);

export const lanAddresses = () => localIPv4().map((entry) => entry.address);

/** The broadcast address of a network, such as 192.168.1.255 for 192.168.1.7/24. */
export function broadcastAddress(address, netmask) {
  const mask = netmask.split('.').map(Number);
  return address.split('.').map((part, i) => (Number(part) | (~mask[i] & 255))).join('.');
}

// The general broadcast leaves through one network only, so each is addressed too.
const everyone = () => [...new Set([
  '255.255.255.255', '127.0.0.1', ...localIPv4().map((entry) => broadcastAddress(entry.address, entry.netmask)),
])];

function parse(data) {
  if (data.length > MAX_PACKET_BYTES) return null;
  try {
    const message = JSON.parse(data.toString());
    return message?.game === GAME ? message : null;
  } catch {
    return null;
  }
}

/**
 * Answers players who are looking for a match.
 * @param describe returns { name, port, people, seats } for the answer
 */
export async function announceMatch({ describe, port = DEFAULT_PORT }) {
  const id = randomUUID();
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('message', (data, { address, port: from }) => {
    const message = parse(data);
    if (!Number.isFinite(message?.ask)) return;
    const answer = JSON.stringify({ game: GAME, v: PROTOCOL_VERSION, answer: message.ask, id, ...describe() });
    socket.send(answer, from, address, () => {}); // a lost answer is asked for again
  });
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(port, resolve);
  });
  socket.on('error', () => {}); // typing in the address still works
  return { port: socket.address().port, close: () => socket.close() };
}

function readGame(message, address) {
  const { v, id, name, port, people, seats } = message;
  if (typeof id !== 'string' || id.length > 64 || ![v, port, people, seats].every(Number.isSafeInteger)) return null;
  if (port < 1 || port > 65535) return null;
  return { id, name: cleanName(name) || 'Unnamed', address, port, people, seats, compatible: v === PROTOCOL_VERSION };
}

/**
 * Looks for matches until stopped. onChange gets the current list every second,
 * and at once when a match appears: [{ id, name, address, port, people, seats,
 * compatible, latencyMs }].
 */
export function findMatches({ onChange, port = DEFAULT_PORT, targets = everyone }) {
  const games = new Map();
  let socket = null;
  let stopped = false;

  const report = () => onChange([...games.values()]
    .map(({ seenAt, ...game }) => game)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));

  function open() {
    const opened = createSocket('udp4');
    socket = opened;
    opened.on('message', (data, { address }) => {
      const message = parse(data);
      const now = performance.now();
      if (!Number.isFinite(message?.answer)) return;
      const game = readGame(message, address);
      if (!game) return;
      const known = games.get(game.id);
      // A host on two networks answers from both. Stay with the first that works.
      if (known && known.address !== address && now - known.seenAt < ASK_MS * 2) return;
      if (!known && games.size >= MAX_GAMES) return;
      games.set(game.id, { ...game, latencyMs: Math.max(0, Math.round(now - message.answer)), seenAt: now });
      if (!known) report();
    });
    opened.on('error', () => {
      if (socket === opened) socket = null; // the next question opens another
      opened.close();
    });
    opened.bind(0, () => {
      if (stopped) return;
      opened.setBroadcast(true);
      ask();
    });
  }

  function ask() {
    const question = JSON.stringify({ game: GAME, ask: performance.now() });
    for (const target of targets()) socket?.send(question, port, target, () => {}); // some networks refuse
  }

  const timer = setInterval(() => {
    const now = performance.now();
    for (const [id, { seenAt }] of games) if (now - seenAt > FORGET_MS) games.delete(id);
    report();
    if (socket) ask();
    else open();
  }, ASK_MS);
  open();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      const old = socket;
      socket = null;
      old?.close();
    },
  };
}
