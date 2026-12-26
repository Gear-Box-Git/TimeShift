// One player's input for one tick is a 16-bit integer: five buttons, then the
// aim as one of AIM_STEPS directions (0 = right, then clockwise on screen).
export const INPUT = Object.freeze({
  UP: 1,
  DOWN: 2,
  LEFT: 4,
  RIGHT: 8,
  FIRE: 16,
});
export const AIM_STEPS = 2048;
export const INPUT_MASK = 0xffff;
const AIM_SHIFT = 5;
const BUTTON_MASK = (1 << AIM_SHIFT) - 1;

export const encodeInput = (buttons, aim) => (buttons & BUTTON_MASK) | (aim << AIM_SHIFT);
export const aimOf = (input) => (input & INPUT_MASK) >> AIM_SHIFT;
/** The same input with every button up; the aim stays where it was. */
export const releaseButtons = (input) => input & ~BUTTON_MASK;

/** The aim closest to the direction (dx, dy). For players and bots, not the simulation. */
export function aimTowards(dx, dy) {
  const turn = Math.atan2(dy, dx) / (2 * Math.PI);
  return (Math.round(turn * AIM_STEPS) + AIM_STEPS) % AIM_STEPS;
}

export const aimAngle = (aim) => (aim / AIM_STEPS) * 2 * Math.PI;
