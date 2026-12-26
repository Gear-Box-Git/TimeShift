// The score bar, timeline and key hints around the arena.
import { MAX_GHOSTS, PHASE, ROUND_TICKS, SCORE_TO_WIN, TICK_RATE } from '../sim/index.js';
import { playhead, roundTick } from './clock.js';
import { playerName } from './players.js';

const $ = (id) => document.getElementById(id);

function createSide(player) {
  const side = document.createElement('div');
  side.className = `side p${player + 1}`;
  side.innerHTML = `
    <span class="score"><b>0</b><i>/${SCORE_TO_WIN}</i></span>
    <span class="who">
      <span class="name"><span class="shape p${player + 1}"></span><span data-name></span></span>
      <span class="ghosts" role="img"></span>
    </span>`;
  return {
    element: side,
    score: side.querySelector('.score b'),
    name: side.querySelector('[data-name]'),
    ghosts: side.querySelector('.ghosts'),
  };
}

export function createHud() {
  const clock = document.querySelector('.clock');
  const written = new Map();
  let sides = [];

  // The DOM is only touched when a value changes, not on every frame.
  function write(key, value, apply) {
    if (written.get(key) === value) return;
    written.set(key, value);
    apply(value);
  }
  const text = (key, element, value) => write(key, value, () => { element.textContent = value; });

  // Seats alternate between the left and the right of the clock.
  function seat(count) {
    written.clear();
    sides = Array.from({ length: count }, (_, player) => createSide(player));
    const every = (rest) => sides.filter((_, player) => player % 2 === rest).map(({ element }) => element);
    $('sides-left').replaceChildren(...every(0));
    $('sides-right').replaceChildren(...every(1));
    document.querySelector('.hud').classList.toggle('crowded', count > 2);
  }

  function drawGhosts(player, state) {
    const { ghosts, name } = sides[player];
    const pips = state ? state.ghosts.filter((g) => g.owner === player).map((g) => g.alive) : [];
    write(`ghosts${player}`, pips.join(), () => {
      const items = Array.from({ length: MAX_GHOSTS }, (_, i) => {
        const pip = document.createElement('span');
        pip.className = `pip${i < pips.length ? ' on' : ''}${pips[i] === false ? ' spent' : ''}`;
        return pip;
      });
      const label = document.createElement('span');
      label.className = 'ghosts-label';
      label.textContent = 'Ghosts';
      ghosts.replaceChildren(label, ...items);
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
    update(view, isLan) {
      const { state, status } = view;
      const count = state?.players.length ?? 2;
      if (count !== sides.length) seat(count);
      sides.forEach((side, player) => {
        text(`name${player}`, side.name, playerName(player, view));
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
      text('esc', $('esc-label'), isLan ? 'Menu' : 'Pause');
    },
    setMuted(muted) {
      $('mute').lastElementChild.textContent = muted ? 'Sound off' : 'Sound on';
    },
  };
}
