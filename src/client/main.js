// Wires menu, session, input, renderer, HUD and sound together.
import { SEAT_HOLD_MS, SEAT_TOKEN_KEY } from '../net/protocol.js';
import { PHASE } from '../sim/index.js';
import { createAudio } from './audio.js';
import { countdownNumber } from './clock.js';
import { createDemo } from './demo.js';
import { createHud, playerName } from './hud.js';
import { createInput, isGameKey } from './input.js';
import { createLocalSession } from './local-session.js';
import { ARENA_HEIGHT, ARENA_WIDTH, createRenderer } from './renderer.js';

const $ = (id) => document.getElementById(id);
// Lets the last elimination land, and keeps a player who is still hammering
// Enter to fire from starting a rematch by accident.
const MATCH_OVER_DELAY_MS = 1200;
// After a panel or the menu opens, game keys do nothing to it until both players
// have left them alone for this long. Players do not stop mashing at once.
const QUIET_MS = 700;

const input = createInput();
const audio = createAudio();
const hud = createHud();
const renderer = createRenderer($('arena'));
const previewRenderer = createRenderer($('preview'), { captions: false });
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

let demo = createDemo();
let session = null; // null while the menu is open
let isLan = false;
let escOpen = false; // the pause panel locally, the leave panel on LAN
let matchOverSince = null;
let lastCountdown = null;
let lanAddresses = [];
let noteTurn = 0; // identifies the latest writer of the LAN note
let launch = 0; // identifies the latest start, so a slow LAN import cannot revive an old one

window.__timeShift = { get session() { return session; } };

// ---- Starting and leaving --------------------------------------------------

function openGame(nextSession, lan) {
  session = nextSession;
  isLan = lan;
  escOpen = false;
  matchOverSince = null;
  lastCountdown = null;
  demo = null;
  renderer.reset();
  $('menu').hidden = true;
  $('game').hidden = false;
  document.activeElement?.blur();
  layout();
}

function startLocal() {
  launch++;
  openGame(createLocalSession(), false);
}

function sessionStore() {
  try {
    const store = window.sessionStorage;
    store.getItem('');
    return store;
  } catch {
    const values = new Map();
    return {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, String(value)); },
      removeItem: (key) => { values.delete(key); },
    };
  }
}

async function startLan() {
  const id = ++launch;
  try {
    const { createLanSession } = await import('../net/lan-session.js');
    if (id !== launch) return;
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    openGame(createLanSession({ url: `${scheme}://${window.location.host}/ws`, storage: sessionStore() }), true);
  } catch (error) {
    console.error(error);
    if (id !== launch) return;
    noteTurn++;
    $('lan-note').textContent = 'LAN play could not start. Reload the page and try again.';
  }
}

function openMenu() {
  launch++;
  session?.destroy();
  session = null;
  showPanel(null);
  demo = createDemo();
  input.setPlaying(false);
  previewRenderer.reset();
  $('game').hidden = true;
  $('menu').hidden = false;
  $('rejoin-note').hidden = true;
  layout();
  waitForQuiet();
  checkLan();
  $(isLan ? 'play-lan' : 'play-local').focus();
}

function setEscOpen(open) {
  escOpen = open;
  session.setPaused?.(open);
}

function rematch() {
  const { status, localPlayers } = session.view();
  if (localPlayers.length === 1 && status.rematchVotes[localPlayers[0]]) return;
  session.rematch();
}

// ---- LAN availability ------------------------------------------------------

function addressList() {
  return lanAddresses.map((address) => {
    const line = document.createElement('span');
    line.className = 'address';
    line.textContent = address.replace(/^http:\/\//, '');
    return line;
  });
}

async function checkLan() {
  const note = $('lan-note');
  const turn = ++noteTurn;
  try {
    if (globalThis.TIME_SHIFT_STANDALONE) throw new Error('No server behind a standalone page');
    const response = await fetch('/api/info', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { addresses } = await response.json();
    if (turn !== noteTurn) return;
    lanAddresses = addresses.filter((address) => typeof address === 'string');
    $('play-lan').disabled = false;
    if (lanAddresses.length > 0) note.replaceChildren('On the other computer, open', ...addressList());
    else note.textContent = 'No network connection found. Connect to a network to play from another computer.';
  } catch {
    if (turn !== noteTurn) return;
    const command = document.createElement('kbd');
    command.textContent = 'npm start';
    note.replaceChildren('LAN play needs the game server. Run ', command, ' in the project folder, then open the address it prints.');
  }
}

/** After a reload in the middle of a LAN match, says how to get back in. */
function offerRejoin() {
  if (globalThis.TIME_SHIFT_STANDALONE || !sessionStore().getItem(SEAT_TOKEN_KEY)) return;
  $('rejoin-note').hidden = false;
  setTimeout(() => { $('rejoin-note').hidden = true; }, SEAT_HOLD_MS);
}

// ---- Overlay ---------------------------------------------------------------

const STATUS_TITLES = {
  connecting: 'Connecting',
  waiting: 'Waiting for an opponent',
  paused: 'Opponent disconnected',
  reconnecting: 'Connection lost',
  resuming: 'Resuming',
  full: 'Match is full',
  ended: 'Match ended',
};

const paragraph = (text) => {
  const element = document.createElement('p');
  element.textContent = text;
  return element;
};

const shape = (player) => {
  const element = document.createElement('span');
  element.className = `shape p${player + 1}`;
  return element;
};

function matchOverPanel({ state, localPlayers, status }) {
  const { winner, scores } = state;
  const name = playerName(winner, localPlayers);
  const title = name === 'You' ? 'You win' : `${name} wins`;
  const voted = localPlayers.length === 1 && status.rematchVotes[localPlayers[0]];
  return {
    key: `over:${title}:${scores}:${status.rematchVotes}`,
    title: [shape(winner), title],
    body: () => {
      const final = document.createElement('p');
      final.className = 'final';
      final.innerHTML = `<span class="p1">${scores[0]}</span> – <span class="p2">${scores[1]}</span>`;
      const votes = status.rematchVotes.flatMap((vote, player) => {
        if (!vote) return [];
        const line = document.createElement('p');
        line.className = 'vote';
        line.append(shape(player), `${playerName(player, localPlayers)}: ready for a rematch`);
        return [line];
      });
      return [final, paragraph(`Decided in round ${state.round}.`), ...votes];
    },
    buttons: [
      voted
        ? { label: 'Waiting for opponent', disabled: true }
        : { label: 'Rematch', key: 'Enter', action: rematch, primary: true },
      { label: 'Back to menu', key: 'Esc', action: openMenu },
    ],
    onEnter: rematch,
    onEscape: openMenu,
  };
}

/** Which panel covers the arena right now, or null during play. */
function currentPanel(view, nowMs) {
  const { kind, message } = view.status;
  if (escOpen && (kind !== 'playing' || view.state?.phase === PHASE.MATCH_OVER)) setEscOpen(false);
  if (kind !== 'playing') {
    const showAddresses = kind === 'waiting' && lanAddresses.length > 0;
    return {
      key: `status:${kind}`,
      detail: message, // may count down, so it is refreshed without rebuilding the buttons
      title: [STATUS_TITLES[kind] ?? 'Please wait'],
      body: () => [
        paragraph(message),
        ...(showAddresses ? [paragraph('On the other computer, open'), ...addressList()] : []),
      ],
      buttons: [{ label: kind === 'full' || kind === 'ended' ? 'Back to menu' : 'Leave', key: 'Esc', action: openMenu }],
      onEscape: openMenu,
    };
  }

  if (view.state?.phase === PHASE.MATCH_OVER) {
    matchOverSince ??= nowMs;
    return nowMs - matchOverSince >= MATCH_OVER_DELAY_MS ? matchOverPanel(view) : null;
  }
  matchOverSince = null;

  if (!escOpen) return null;
  const resume = () => setEscOpen(false);
  return {
    key: 'esc',
    title: [isLan ? 'Leave the match?' : 'Paused'],
    body: () => (isLan ? [paragraph('The round keeps running while this is open.')] : [paragraph('The round is frozen where you left it.')]),
    buttons: [
      { label: isLan ? 'Keep playing' : 'Resume', key: 'Esc', action: resume, primary: true, focus: true },
      { label: isLan ? 'Leave match' : 'Quit to menu', action: openMenu },
    ],
    onEscape: resume,
  };
}

let panel = null;
let panelOpenedAt = -Infinity;
let quietUntil = -Infinity;

const waitForQuiet = () => { quietUntil = performance.now() + QUIET_MS; };
const panelGroup = (item) => item?.key.split(':')[0];

function showPanel(next) {
  const changed = next?.key !== panel?.key;
  const opened = next && panelGroup(next) !== panelGroup(panel);
  const refreshed = next?.detail !== panel?.detail;
  panel = next;
  if (!changed) {
    if (refreshed) $('overlay-body').replaceChildren(...panel.body());
    return;
  }
  document.activeElement?.blur();
  $('overlay').hidden = !panel;
  if (!panel) return;
  if (opened) {
    panelOpenedAt = performance.now();
    waitForQuiet();
  }
  $('overlay-title').replaceChildren(...panel.title);
  $('overlay-body').replaceChildren(...panel.body());
  $('overlay-buttons').replaceChildren(...panel.buttons.map(({ label, key, action, primary, disabled }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `button${primary ? ' primary' : ''}`;
    button.disabled = Boolean(disabled);
    button.append(label);
    if (key) {
      const hint = document.createElement('kbd');
      hint.textContent = key;
      button.append(hint);
    }
    if (action) button.addEventListener('click', action);
    return button;
  }));
  // Panels that can appear in the middle of a fight take no focus, or a fire key
  // would press their button.
  if (panel.buttons[0].focus) $('overlay-buttons').firstElementChild.focus();
}

// ---- Keys ------------------------------------------------------------------

// Menu only: in a panel, an arrow is more likely a player still moving.
function moveFocus(event) {
  const buttons = [...document.querySelectorAll('#menu .button:not(:disabled)')];
  event.preventDefault();
  const step = event.code === 'ArrowDown' ? 1 : -1;
  const index = buttons.indexOf(document.activeElement);
  buttons[index < 0 ? 0 : (index + step + buttons.length) % buttons.length].focus();
}

const swallowed = new Set(); // keys whose release must not press a button either

/** Whether a key press comes from play, or is a held key, and must not reach a button. */
function isStrayPress(event) {
  if (!isGameKey(event.code) || (session && !panel)) return false;
  if (event.repeat) return true;
  if (performance.now() >= quietUntil) return false;
  waitForQuiet();
  return true;
}

window.addEventListener('keyup', (event) => {
  if (swallowed.delete(event.code)) event.preventDefault();
});
window.addEventListener('keydown', (event) => {
  audio.unlock();
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (isStrayPress(event)) {
    event.preventDefault();
    swallowed.add(event.code);
    return;
  }
  if (event.repeat) return;
  if (event.code === 'KeyM') {
    toggleMute();
  } else if (event.code === 'Escape' && session) {
    event.preventDefault();
    if (panel) {
      // An Escape meant to pause must not leave through a panel that just appeared.
      if (panelGroup(panel) === 'esc' || performance.now() - panelOpenedAt >= QUIET_MS) panel.onEscape();
    } else if (session.view().state?.phase !== PHASE.MATCH_OVER) setEscOpen(true);
  } else if (event.code === 'Enter' && panel?.onEnter && document.activeElement?.tagName !== 'BUTTON') {
    event.preventDefault();
    panel.onEnter();
  } else if ((event.code === 'ArrowDown' || event.code === 'ArrowUp') && !session) {
    moveFocus(event);
  }
});
window.addEventListener('pointerdown', () => audio.unlock());

function toggleMute() {
  hud.setMuted(audio.toggleMute());
}

document.addEventListener('visibilitychange', () => {
  // Nobody should lose a local round to a switched tab.
  if (document.hidden && session && !isLan && session.view().state.phase !== PHASE.MATCH_OVER) setEscOpen(true);
});

// ---- Layout and main loop --------------------------------------------------

function layout() {
  if (!session) {
    previewRenderer.resize($('preview').parentElement.clientWidth);
    return;
  }
  const game = $('game');
  const style = window.getComputedStyle(game);
  const availableWidth = game.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const width = Math.floor(Math.min(availableWidth, ($('stage').clientHeight * ARENA_WIDTH) / ARENA_HEIGHT));
  // The bars line up with the arena, but never get too narrow for their text.
  game.style.setProperty('--arena-width', `${Math.min(availableWidth, Math.max(width, 760))}px`);
  renderer.resize(width);
}

function frame(nowMs) {
  requestAnimationFrame(frame);
  if (!session) {
    if (!reducedMotion.matches) demo.update(nowMs);
    previewRenderer.addEvents(demo.drainEvents(), nowMs);
    previewRenderer.render(demo.view(), nowMs);
    return;
  }

  session.update(nowMs, input.sample(nowMs));
  const view = session.view();
  const events = session.drainEvents();
  events.forEach(audio.play);
  const number = view.state && view.status.kind === 'playing' ? countdownNumber(view.state) : null;
  if (number !== null && number !== lastCountdown) audio.play({ type: 'countdown' });
  lastCountdown = number;

  renderer.addEvents(events, nowMs);
  renderer.render(view, nowMs);
  hud.update(view, isLan);
  showPanel(currentPanel(view, nowMs));
  input.setPlaying(panel === null);
}

$('play-local').addEventListener('click', startLocal);
$('play-lan').addEventListener('click', startLan);
$('mute').addEventListener('click', (event) => {
  toggleMute();
  event.currentTarget.blur(); // or Space would press it again
});
hud.setMuted(audio.muted);
window.addEventListener('resize', layout);
layout();
checkLan();
offerRejoin();
requestAnimationFrame(frame);
