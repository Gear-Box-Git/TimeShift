// Collects the keyboard and mouse into one sample per frame.
// Physical key codes are used, so the layout holds on AZERTY and others.
import { INPUT, TICK_MS } from '../sim/index.js';

const BUTTONS = {
  KeyW: INPUT.UP, KeyS: INPUT.DOWN, KeyA: INPUT.LEFT, KeyD: INPUT.RIGHT,
  ArrowUp: INPUT.UP, ArrowDown: INPUT.DOWN, ArrowLeft: INPUT.LEFT, ArrowRight: INPUT.RIGHT,
  Space: INPUT.FIRE, Mouse0: INPUT.FIRE,
};

export const isGameKey = (code) => Object.hasOwn(BUTTONS, code);

export function createInput(target = window) {
  const held = new Set();
  // Fresh presses, by code, with the time they were first sampled. A press stays
  // in the sample for a whole tick, so a tick is certain to see it however short
  // the tap was and whatever the display's refresh rate.
  const taps = new Map();
  // Keys that went down while not playing. They mean nothing until released:
  // Space on a Resume button must not also fire.
  const ignored = new Set();
  let playing = false;
  let pointer = null; // last known mouse position in the page

  const clear = () => {
    held.clear();
    taps.clear();
    ignored.clear();
  };

  function press(code, repeat) {
    if (held.has(code) || (ignored.has(code) && repeat)) return;
    if (playing) {
      ignored.delete(code);
      held.add(code);
      taps.set(code, null);
    } else {
      ignored.add(code);
    }
  }
  const release = (code) => held.delete(code) || ignored.delete(code);
  const track = (event) => { pointer = { x: event.clientX, y: event.clientY }; };

  target.addEventListener('keydown', (event) => {
    if (event.code.startsWith('Meta')) clear(); // macOS sends no keyup while Cmd is down
    if (!isGameKey(event.code) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (playing) event.preventDefault();
    press(event.code, event.repeat);
  });
  target.addEventListener('keyup', (event) => {
    if (release(event.code) && playing) event.preventDefault();
  });
  target.addEventListener('mousemove', track);
  target.addEventListener('mousedown', (event) => {
    track(event);
    if (event.button !== 0 || event.target.closest?.('button')) return;
    if (playing) event.preventDefault(); // no text selection or dragging
    press('Mouse0', false);
  });
  target.addEventListener('mouseup', (event) => { if (event.button === 0) release('Mouse0'); });
  target.addEventListener('contextmenu', (event) => { if (playing) event.preventDefault(); });
  target.addEventListener('blur', clear);
  document.addEventListener('visibilitychange', clear);

  return {
    /** While not playing, keys keep their normal browser behaviour and no button is down. */
    setPlaying(value) {
      if (playing === value) return;
      playing = value;
      taps.clear();
    },

    /** Call once per frame. Returns { buttons, pointer }; pointer is { x, y } in the page, or null. */
    sample(nowMs) {
      let buttons = 0;
      if (playing) {
        for (const code of held) buttons |= BUTTONS[code];
        for (const [code, since] of taps) {
          buttons |= BUTTONS[code];
          if (since === null) taps.set(code, nowMs);
          else if (nowMs - since >= TICK_MS) taps.delete(code);
        }
      }
      return { buttons, pointer };
    },
  };
}
