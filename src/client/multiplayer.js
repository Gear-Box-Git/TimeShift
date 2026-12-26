// The multiplayer screen: the matches found on this network, a match of your own,
// and an address to type in when a network hides matches from each other.
import { cleanName, DEFAULT_PORT, MAX_NAME_LENGTH } from '../net/protocol.js';

const $ = (id) => document.getElementById(id);
const NAME_KEY = 'timeshift.name';
const SLOW_SEARCH_MS = 6000;

/** "192.168.1.5" or "192.168.1.5:3000" as a WebSocket URL, or null. */
export function matchUrl(text) {
  const match = text.trim().match(/^([a-z0-9.-]+)(?::(\d{1,5}))?$/i);
  if (!match) return null;
  const port = Number(match[2] ?? DEFAULT_PORT);
  return port >= 1 && port <= 65535 ? `ws://${match[1]}:${port}/ws` : null;
}

function describeGame({ people, seats, compatible, latencyMs }) {
  if (!compatible) return 'Different version of the game';
  if (people >= seats) return 'Match in progress';
  return `${people} of ${seats} players · ${latencyMs} ms`;
}

/** @param options.host called with the player's name; options.join with (url, name) */
export function createMultiplayer({ host, join }) {
  let games = [];
  let drawn = null;
  let openedAt = 0;

  $('player-name').maxLength = MAX_NAME_LENGTH;
  $('player-name').addEventListener('change', () => {
    $('player-name').value = cleanName($('player-name').value);
    try { localStorage.setItem(NAME_KEY, $('player-name').value); } catch { /* asked again next time */ }
  });

  const name = () => cleanName($('player-name').value) || 'Player';
  const joinGame = ({ address, port }) => join(`ws://${address}:${port}/ws`, name());

  function draw() {
    const slow = games.length === 0 && performance.now() - openedAt > SLOW_SEARCH_MS;
    $('search-note').textContent = games.length > 0 ? ''
      : slow ? 'No matches yet. One of you creates a match, and it appears here for the other.'
        : 'Looking for matches…';
    // Rebuilding under the mouse would lose a click, so only when something shows.
    const key = JSON.stringify(games.map(({ id, name: title, address, port, ...rest }) => (
      [id, title, address, port, describeGame({ ...rest, latencyMs: 0 })])));
    if (key !== drawn) {
      drawn = key;
      const focused = document.activeElement?.dataset.game;
      $('games').replaceChildren(...games.map((game) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button game-row';
        button.dataset.game = game.id;
        button.disabled = !game.compatible || game.people >= game.seats;
        const title = document.createElement('span');
        title.textContent = `Join ${game.name}`;
        button.append(title, document.createElement('small'));
        button.addEventListener('click', () => joinGame(game));
        return button;
      }));
      if (focused) $('games').querySelector(`[data-game="${CSS.escape(focused)}"]`)?.focus();
    }
    [...$('games').children].forEach((row, i) => { row.lastChild.textContent = describeGame(games[i]); });
  }

  window.desktop.onGames((found) => {
    games = found;
    draw();
  });
  $('create-match').addEventListener('click', () => host(name()));
  $('address-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const url = matchUrl($('address').value);
    if (url) join(url, name());
    else showError('That is not an address. It looks like 192.168.1.5.');
  });

  function showError(text) {
    $('multiplayer-error').textContent = text;
  }

  return {
    showError,
    /** Fills in the last used name, or else a suggestion. */
    suggestName(suggestion) {
      let saved = null;
      try { saved = localStorage.getItem(NAME_KEY); } catch { /* use the suggestion */ }
      $('player-name').value = saved || suggestion;
    },
    open() {
      games = [];
      drawn = null;
      openedAt = performance.now();
      showError('');
      draw();
      window.desktop.startSearch();
    },
    close() {
      window.desktop.stopSearch();
    },
  };
}
