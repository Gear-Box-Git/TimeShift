// The score bar, timeline and key hints around the arena.
import { MAX_GHOSTS, PHASE, ROUND_TICKS, TICK_RATE } from '../sim/index.js';
import { playhead, roundTick } from './clock.js';

const $ = (id) => document.getElementById(id);

const KEY_HINTS = [
  '<kbd>WASD</kbd> move &nbsp;<kbd>F</kbd> fire &nbsp;<kbd>G</kbd> hold aim',
  '<kbd>Arrows</kbd> move &nbsp;<kbd>K</kbd> fire &nbsp;<kbd>L</kbd> hold aim',
];

export function playerName(player, localPlayers) {
  if (localPlayers.length !== 1) return `Player ${player + 1}`;
  return localPlayers[0] === player ? 'You' : 'Opponent';
}

export function createHud() {
  const sides = [...document.querySelectorAll('.side')].map((side) => ({
    score: side.querySelector('.score b'),
    name: side.querySelector('[data-name]'),
    ghosts: side.querySelector('.ghosts'),
  }));
  const clock = document.querySelector('.clock');
  const written = new Map();

  // The DOM is only touched when a value changes, not on every frame.
  function write(key, value, apply) {
    if (written.get(key) === value) return;
    written.set(key, value);
    apply(value);
  }
  const text = (key, element, value) => write(key, value, () => { element.textContent = value; });

  $('hint-left').innerHTML = KEY_HINTS[0];
  $('hint-right').innerHTML = KEY_HINTS[1];

  function drawGhosts(player, state) {
    const { ghosts, name } = sides[player];
    const pips = state ? state.ghosts.filter((g) => g.owner === player).map((g) => g.alive) : [];
    write(`ghosts${player}`, pips.join(), () => {
      const items = Array.from({ length: MAX_GHOSTS }, (_, i) => {
        const pip = document.createElement('span');
        pip.className = `pip${i < pips.length ? ' on' : ''}${pips[i] === false ? ' spent' : ''}`;
        return pip;
      });
      ghosts.replaceChildren('Ghosts', ...items);
      ghosts.setAttribute('aria-label', `${name.textContent}: ${pips.length} of ${MAX_GHOSTS} ghosts`);
    });
  }

  function drawKills(state) {
    const kills = state?.kills ?? [];
    write('kills', kills.map((k) => `${k.tick}:${k.victim}`).join(), () => {
      $('kills').replaceChildren(...kills.map(({ tick, victim }) => {
        const mark = document.createElement('span');
        mark.className = `kill p${victim + 1}`;
        mark.style.left = `${(tick / ROUND_TICKS) * 100}%`;
        mark.textContent = '×';
        return mark;
      }));
    });
  }

  return {
    update({ state, localPlayers, status }, isLan) {
      sides.forEach((side, player) => {
        const name = playerName(player, localPlayers);
        text(`name${player}`, side.name, isLan && localPlayers.length === 1 ? `${name} (P${player + 1})` : name);
        text(`score${player}`, side.score, String(state?.scores[player] ?? 0));
        drawGhosts(player, state);
      });
      const left = ROUND_TICKS - (state ? roundTick(state) : 0);
      text('round', $('round'), state ? `Round ${state.round}` : 'Round');
      text('seconds', $('seconds'), String(Math.ceil(left / TICK_RATE)));
      write('idle', state?.phase !== PHASE.PLAYING, (idle) => clock.classList.toggle('idle', idle));
      $('progress').style.transform = `scaleX(${state ? playhead(state) : 0})`;
      drawKills(state);
      const latency = status.latencyMs;
      text('latency', $('latency'), Number.isFinite(latency) ? `Latency ${Math.round(latency)} ms` : '');
      text('esc', $('esc-label'), isLan ? 'Leave' : 'Pause');
    },
    setMuted(muted) {
      $('mute').lastElementChild.textContent = muted ? 'Sound off' : 'Sound on';
    },
  };
}
