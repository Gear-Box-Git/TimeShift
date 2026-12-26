// Wires menu, session, input, renderer, HUD and sound together.
import { DEFAULT_LEVEL, LEVELS } from '../ai/bot.js';
import { createLanSession } from '../net/lan-session.js';
import { MAX_LAN_BOTS } from '../net/protocol.js';
import {
  MAX_PLAYERS, PHASE, SCALE, aimOf, aimTowards, encodeInput, neutralInput,
} from '../sim/index.js';
import { createAudio } from './audio.js';
import { countdownNumber } from './clock.js';
import { createDemo } from './demo.js';
import { createHud } from './hud.js';
import { createInput, isGameKey } from './input.js';
import { createMultiplayer } from './multiplayer.js';
import { playerName } from './players.js';
import { ARENA_HEIGHT, ARENA_WIDTH, createRenderer } from './renderer.js';
import { createSoloSession } from './solo-session.js';

const $ = (id) => document.getElementById(id);
// Lets the last elimination land before the result covers it.
const MATCH_OVER_DELAY_MS = 1200;
// After a panel or the menu opens, game keys and clicks do nothing to it until the
// player has left them alone for this long. Nobody stops shooting at once.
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
let hosting = null; // { visible, addresses } while this computer hosts the match
let escOpen = false; // the pause panel in a solo match, the match menu on LAN
let aim = null; // kept while the mouse is somewhere it cannot aim
let soloSetup = { bots: 1, level: DEFAULT_LEVEL };
let matchOverSince = null;
let lastCountdown = null;
let launch = 0; // identifies the latest start, so a slow one cannot revive an old one

window.__timeShift = { get session() { return session; } };

// ---- Starting and leaving --------------------------------------------------

function openGame(nextSession, lan) {
  session = nextSession;
  isLan = lan;
  escOpen = false;
  playing = false;
  aim = null;
  matchOverSince = null;
  lastCountdown = null;
  demo = null;
  renderer.reset();
  $('menu').hidden = true;
  $('game').hidden = false;
  document.activeElement?.blur();
  layout();
}

function startSolo() {
  launch++;
  openGame(createSoloSession(soloSetup), false);
}

// Lets a player whose game crashed take their seat back.
function seatStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function joinMatch(url, name) {
  launch++;
  multiplayer.close();
  openGame(createLanSession({ url, name, storage: seatStorage() }), true);
}

async function hostMatch(name) {
  const id = ++launch;
  multiplayer.showError('');
  try {
    const started = await window.desktop.startHost(name);
    if (id !== launch) {
      window.desktop.stopHost();
      return;
    }
    hosting = started;
    joinMatch(`ws://127.0.0.1:${started.port}/ws`, name);
  } catch (error) {
    console.error(error);
    if (id === launch) multiplayer.showError('The match could not be created. Restart the game and try again.');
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
  if (hosting) window.desktop.stopHost();
  hosting = null;
  layout();
  waitForQuiet();
  showScreen(isLan ? 'multiplayer' : 'home');
}

/** Switches between the parts of the menu. */
function showScreen(name) {
  launch++; // whatever was starting is no longer wanted
  $('home').hidden = name !== 'home';
  $('multiplayer').hidden = name !== 'multiplayer';
  if (name === 'multiplayer') multiplayer.open();
  else multiplayer.close();
  $(name === 'home' ? (isLan ? 'play-lan' : 'play-solo') : 'create-match').focus();
}

function setEscOpen(open) {
  escOpen = open;
  session.setPaused?.(open);
}

function rematch() {
  const { status, you } = session.view();
  if (!status.rematchVotes[you]) session.rematch();
}

// ---- Choosing the AI players -----------------------------------------------

function optionRow(label, options, chosen, choose) {
  const row = document.createElement('div');
  row.className = 'option-row';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  const name = document.createElement('span');
  name.textContent = label;
  row.append(name, ...options.map(({ value, text }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'option';
    button.dataset.option = `${label}:${value}`;
    button.textContent = text;
    button.setAttribute('aria-pressed', String(value === chosen));
    button.addEventListener('click', () => choose(value));
    return button;
  }));
  return row;
}

/** Controls for { bots, level }. onChange gets the new setup. */
function aiPicker(setup, { min, max }, onChange) {
  const counts = Array.from({ length: max - min + 1 }, (_, i) => ({ value: min + i, text: min + i === 0 ? 'None' : String(min + i) }));
  const levels = LEVELS.map((level) => ({ value: level, text: level[0].toUpperCase() + level.slice(1) }));
  const picker = document.createElement('div');
  picker.className = 'ai-picker';
  picker.append(optionRow('AI players', counts, setup.bots, (bots) => onChange({ ...setup, bots })));
  if (setup.bots > 0) picker.append(optionRow('AI skill', levels, setup.level, (level) => onChange({ ...setup, level })));
  return picker;
}

/** Runs a change that rebuilds option buttons, keeping the keyboard focus. */
function keepingFocus(rebuild) {
  const option = document.activeElement?.dataset.option;
  rebuild();
  if (option) document.querySelector(`main:not([hidden]) [data-option="${option}"]`)?.focus();
}

function drawSoloPicker() {
  keepingFocus(() => $('solo-setup').replaceChildren(aiPicker(soloSetup, { min: 1, max: MAX_PLAYERS - 1 }, (setup) => {
    soloSetup = setup;
    drawSoloPicker();
  })));
}

/** The picker for the match in progress. It takes effect with the next match. */
function matchPicker({ status }) {
  if (!status.setup) return [];
  const limits = isLan ? { min: 0, max: MAX_LAN_BOTS } : { min: 1, max: MAX_PLAYERS - 1 };
  return [aiPicker(status.setup, limits, (setup) => {
    if (!isLan) soloSetup = setup;
    session.configure(setup);
  })];
}
const setupKey = ({ status }) => (status.setup ? `${status.setup.bots}${status.setup.level}` : '');

// ---- Overlay ---------------------------------------------------------------

const STATUS_TITLES = {
  connecting: 'Connecting',
  waiting: 'Waiting for a player',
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

function matchOverPanel(view) {
  const { state, you, status } = view;
  const { winner, scores } = state;
  const name = playerName(winner, view);
  const title = name === 'You' ? 'You win' : `${name} wins`;
  const voted = status.rematchVotes[you];
  return {
    key: `over:${title}:${scores}:${status.rematchVotes}:${setupKey(view)}`,
    title: [shape(winner), title],
    body: () => {
      const final = document.createElement('p');
      final.className = 'final';
      final.append(...scores.map((score, player) => {
        const line = document.createElement('span');
        line.className = `p${player + 1}`;
        line.title = playerName(player, view);
        line.append(shape(player), String(score));
        return line;
      }));
      const votes = status.rematchVotes.flatMap((vote, player) => {
        if (!vote) return [];
        const line = document.createElement('p');
        line.className = 'vote';
        line.append(shape(player), `${playerName(player, view)}: ready for a rematch`);
        return [line];
      });
      return [final, paragraph(`Decided in round ${state.round}.`), ...votes, ...matchPicker(view)];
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

/** How the other player gets into the match hosted here. */
function hostHelp() {
  const address = hosting.addresses.length > 0 ? paragraph(`Address of this match: ${hosting.addresses.join(' or ')}`) : null;
  if (address) address.className = 'address-line';
  return [
    paragraph(hosting.visible
      ? 'On the other computer, open Time Shift and choose Multiplayer. This match is in the list.'
      : 'This match cannot show itself on the network. The other player has to type in its address.'),
    paragraph('If Windows asks about network access, choose Allow.'),
    ...(address ? [address] : []),
  ];
}

/** Which panel covers the arena right now, or null during play. */
function currentPanel(view, nowMs) {
  const { kind, message } = view.status;
  if (escOpen && (kind !== 'playing' || view.state?.phase === PHASE.MATCH_OVER)) setEscOpen(false);
  if (kind !== 'playing') {
    return {
      key: `status:${kind}:${kind === 'waiting' ? setupKey(view) : ''}`,
      detail: message, // may count down, so it is refreshed without rebuilding the buttons
      title: [STATUS_TITLES[kind] ?? 'Please wait'],
      body: () => [
        paragraph(message),
        ...(kind === 'waiting' && hosting ? hostHelp() : []),
        ...(kind === 'waiting' ? matchPicker(view) : []),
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
    key: `esc:${isLan ? setupKey(view) : ''}`,
    title: [isLan ? 'Match menu' : 'Paused'],
    body: () => (isLan
      ? [
        paragraph(`The round keeps running while this is open.${hosting ? ' You host this match, so leaving ends it.' : ''}`),
        paragraph('Changes to the AI players start with the next match.'),
        ...matchPicker(view),
      ]
      : [paragraph('The round is frozen where you left it.')]),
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
let playing = false; // whether the last frame was open to play
let interrupted = false; // whether the panel appeared in the middle of play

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
  $('overlay').hidden = !panel;
  if (!panel) {
    document.activeElement?.blur();
    return;
  }
  if (opened) {
    panelOpenedAt = performance.now();
    interrupted = playing && panelGroup(next) !== 'esc';
    waitForQuiet();
  }
  $('overlay-title').replaceChildren(...panel.title);
  keepingFocus(() => $('overlay-body').replaceChildren(...panel.body()));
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
  if (opened && panel.buttons[0].focus) $('overlay-buttons').firstElementChild.focus();
}

// ---- Keys and clicks ------------------------------------------------------------------

// Menu only: in a panel, an arrow is more likely a player still moving.
function moveFocus(event) {
  const buttons = [...document.querySelectorAll('#menu .button:not(:disabled)')].filter((button) => button.offsetParent);
  if (buttons.length === 0) return;
  event.preventDefault();
  const step = event.code === 'ArrowDown' ? 1 : -1;
  const index = buttons.indexOf(document.activeElement);
  buttons[index < 0 ? 0 : (index + step + buttons.length) % buttons.length].focus();
}

const swallowed = new Set(); // keys whose release must not press a button either

/** Whether a key press comes from play, or is a held key, and must not reach a button. */
function isStrayPress(event) {
  if (session && !panel) return false;
  if (event.repeat && (isGameKey(event.code) || event.code === 'Enter')) return true;
  if (!isGameKey(event.code)) return false;
  if (performance.now() >= quietUntil) return false;
  waitForQuiet();
  return true;
}

window.addEventListener('keyup', (event) => {
  if (swallowed.delete(event.code)) event.preventDefault();
});
window.addEventListener('keydown', (event) => {
  audio.unlock();
  if (event.target.matches?.('input')) {
    if (event.code === 'Escape') event.target.blur();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (isStrayPress(event)) {
    event.preventDefault();
    swallowed.add(event.code);
    return;
  }
  if (event.repeat) return;
  if (event.code === 'KeyM') {
    toggleMute();
  } else if (event.code === 'Escape' && !session) {
    if (!$('multiplayer').hidden) showScreen('home');
  } else if (event.code === 'Escape') {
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

// A player still shooting must not press a button of a panel that just appeared.
$('overlay').addEventListener('click', (event) => {
  const byKeyboard = event.detail === 0;
  if (byKeyboard || !interrupted || performance.now() >= quietUntil) return;
  event.preventDefault();
  event.stopPropagation();
  waitForQuiet();
}, { capture: true });

function toggleMute() {
  hud.setMuted(audio.toggleMute());
}

document.addEventListener('visibilitychange', () => {
  // Nobody should lose a solo round to a switched tab.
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

/** What the player does right now, aiming from their character to the mouse. */
function readInput(nowMs) {
  const { buttons, pointer } = input.sample(nowMs);
  const { state, you } = session.view();
  const me = state?.players[you];
  if (!me) return 0;
  aim ??= aimOf(neutralInput(you));
  if (pointer && !panel) {
    const target = renderer.toArena(pointer);
    const [dx, dy] = [target.x - me.x, target.y - me.y];
    if (Math.hypot(dx, dy) > 2 * SCALE) aim = aimTowards(dx, dy);
  }
  return encodeInput(buttons, aim);
}

function frame(nowMs) {
  requestAnimationFrame(frame);
  if (!session) {
    if (!reducedMotion.matches) demo.update(nowMs);
    previewRenderer.addEvents(demo.drainEvents(), nowMs);
    previewRenderer.render(demo.view(), nowMs);
    return;
  }

  session.update(nowMs, readInput(nowMs));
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
  playing = panel === null;
  input.setPlaying(playing);
}

$('play-solo').addEventListener('click', startSolo);
$('play-lan').addEventListener('click', () => {
  isLan = true;
  showScreen('multiplayer');
});
$('back').addEventListener('click', () => showScreen('home'));
$('quit').addEventListener('click', () => window.desktop.quit());

let fullscreen = false;
function showFullscreen(value) {
  fullscreen = value;
  $('fullscreen').textContent = value ? 'Play in a window' : 'Play full screen';
}
$('fullscreen').addEventListener('click', () => window.desktop.setFullscreen(!fullscreen));
window.desktop.onFullscreen(showFullscreen);

const multiplayer = createMultiplayer({ host: hostMatch, join: joinMatch });
window.desktop.info().then((info) => {
  multiplayer.suggestName(info.name);
  showFullscreen(info.fullscreen);
});
// Closing the window leaves the match at once, instead of making the other player wait.
window.addEventListener('pagehide', () => session?.destroy());

$('mute').addEventListener('click', (event) => {
  toggleMute();
  event.currentTarget.blur(); // or Space would press it again
});
hud.setMuted(audio.muted);
window.addEventListener('resize', layout);
new ResizeObserver(layout).observe($('stage')); // its height also depends on the score bar
drawSoloPicker();
layout();
$('play-solo').focus();
requestAnimationFrame(frame);
