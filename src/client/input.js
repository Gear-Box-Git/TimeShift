// Turns keyboard events into one input byte per control scheme.
// Physical key codes are used, so the layout holds on AZERTY and others.
import { INPUT, TICK_MS } from '../sim/constants.js';

export const SCHEMES = [
  {
    KeyW: INPUT.UP, KeyS: INPUT.DOWN, KeyA: INPUT.LEFT, KeyD: INPUT.RIGHT,
    KeyF: INPUT.FIRE, Space: INPUT.FIRE, KeyG: INPUT.LOCK,
  },
  {
    ArrowUp: INPUT.UP, ArrowDown: INPUT.DOWN, ArrowLeft: INPUT.LEFT, ArrowRight: INPUT.RIGHT,
    KeyK: INPUT.FIRE, Enter: INPUT.FIRE, KeyL: INPUT.LOCK,
  },
];

export const isGameKey = (code) => SCHEMES.some((scheme) => Object.hasOwn(scheme, code));

export function createInput(target = window) {
  const held = new Set();
  // Fresh presses, by code, with the time they were first sampled. A press stays
  // in the sample for a whole tick, so a tick is certain to see it however short
  // the tap was and whatever the display's refresh rate.
  const taps = new Map();
  // Keys that went down while not playing. They mean nothing until released:
  // Enter on a Resume button must not also fire.
  const ignored = new Set();
  let playing = false;

  const clear = () => {
    held.clear();
    taps.clear();
    ignored.clear();
  };

  target.addEventListener('keydown', (event) => {
    if (event.code.startsWith('Meta')) clear(); // macOS sends no keyup while Cmd is down
    if (!isGameKey(event.code) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (playing) event.preventDefault();
    if (held.has(event.code) || (ignored.has(event.code) && event.repeat)) return;
    if (playing) {
      ignored.delete(event.code);
      held.add(event.code);
      taps.set(event.code, null);
    } else {
      ignored.add(event.code);
    }
  });
  target.addEventListener('keyup', (event) => {
    const known = held.delete(event.code) || ignored.delete(event.code);
    if (known && playing) event.preventDefault();
  });
  target.addEventListener('blur', clear);
  document.addEventListener('visibilitychange', clear);

  return {
    /** While not playing, keys keep their normal browser behaviour and samples are 0. */
    setPlaying(value) {
      if (playing === value) return;
      playing = value;
      taps.clear();
    },

    /** Call once per frame. Returns [byte, byte], one per scheme. */
    sample(nowMs) {
      if (!playing) return [0, 0];
      const bytes = [0, 0];
      const press = (code) => SCHEMES.forEach((scheme, i) => { bytes[i] |= scheme[code] ?? 0; });
      held.forEach(press);
      for (const [code, since] of taps) {
        press(code);
        if (since === null) taps.set(code, nowMs);
        else if (nowMs - since >= TICK_MS) taps.delete(code);
      }
      return bytes;
    },
  };
}
