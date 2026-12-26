// Wire protocol shared by the host and the LAN client. Every message is JSON
// with a type `t`. "Tick n" is the step that takes the simulation from
// state.tick === n to n + 1; an input tagged n is used by exactly that step.
//
// A timeline `g` is one uninterrupted run of the host clock. Starting, resuming
// or stalling begins a new one, which voids inputs that were still on their way.
//
// Client to host
//   join    { v, name?, token? }  first message; a known token takes its seat back
//   input   { g, n, b }       inputs for ticks n, n+1, ...
//   idle    {}                the tab stopped drawing: let go of all keys
//   desync  {}                please send the full state
//   ping    { c }             echoed as pong
//   setup   { bots, level }   AI players from the next match on
//   rematch {}  leave {}
//
// Host to client
//   hi      { seat, token }
//   sync    { mode, g, tick, in, votes, match, resume, hold, note,
//             bots, level, names, state? }
//           the lifecycle message; `tick` is due in `in` ms when mode is running
//   ticks   { n, i, p, h?, m? }
//           i: every player's inputs, interleaved, from tick n; p: the host clock
//           in ticks; h: [tick, hash]; m: [tick, how many ms early it arrived]
//   pong    { c }
//   full {}  bye { why }      final: do not reconnect
import { LEVELS } from '../ai/bot.js';
import { INPUT_MASK, MAX_PLAYERS } from '../sim/index.js';

// Raise it with any change to the messages or the simulation: both computers must agree.
export const PROTOCOL_VERSION = 3;
export const APP_ORIGIN = 'timeshift://game';
export const DEFAULT_PORT = 47600; // TCP for matches, UDP for finding them
export const MAX_NAME_LENGTH = 16;

export const LAN_HUMANS = 2;
export const MAX_LAN_BOTS = MAX_PLAYERS - LAN_HUMANS;

// How long a dropped player's seat is kept, and where their browser keeps its key.
export const SEAT_HOLD_MS = 20_000;
export const SEAT_TOKEN_KEY = 'timeshift.lan.token';

export const MAX_MESSAGE_BYTES = 1024;
export const MAX_INPUT_BATCH = 32;
// Inputs further ahead of the host than this are refused.
export const MAX_FUTURE_TICKS = 90;

/** A name fit to show: no control or invisible characters, not too long. */
export function cleanName(name) {
  const visible = String(name ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
  return [...visible].slice(0, MAX_NAME_LENGTH).join('').trim();
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

const VALIDATORS = {
  join: ({ v, name, token }) => isCount(v)
    && (name === undefined || typeof name === 'string')
    && (token === undefined || (typeof token === 'string' && /^[0-9a-f]{32}$/.test(token))),
  input: ({ g, n, b }) => isCount(g) && isCount(n)
    && Array.isArray(b) && b.length > 0 && b.length <= MAX_INPUT_BATCH
    && b.every((input) => isCount(input) && input <= INPUT_MASK),
  setup: ({ bots, level }) => isCount(bots) && bots <= MAX_LAN_BOTS && LEVELS.includes(level),
  ping: ({ c }) => Number.isFinite(c),
  idle: () => true,
  desync: () => true,
  rematch: () => true,
  leave: () => true,
};

/** Returns a well-formed client message, or null. Never throws. */
export function parseClientMessage(text) {
  if (typeof text !== 'string' || text.length > MAX_MESSAGE_BYTES) return null;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return null;
  }
  if (message === null || typeof message !== 'object' || typeof message.t !== 'string') return null;
  if (!Object.hasOwn(VALIDATORS, message.t) || !VALIDATORS[message.t](message)) return null;
  return message;
}
