// Seeded players for fuzzing the simulation.

/** Seeded generator: rand(n) is an integer from 0 to n - 1. */
export function createRandom(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** Holds a random input for a random time. Reaches odd states a sensible player would not. */
export function createMasher(rand) {
  let input = 0;
  let left = 0;
  return () => {
    if (left-- <= 0) {
      input = rand(1 << 18); // wider than an input, which must be harmless
      left = rand(40);
    }
    return input;
  };
}
