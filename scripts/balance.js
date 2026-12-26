// Plays AI matches and reports how they go. Run after changing the arena, the
// tuning or the AI:
//   node scripts/balance.js [matches per line-up]
import { createBot } from '../src/ai/bot.js';
import { PHASE, TICK_RATE, createMatch, step } from '../src/sim/index.js';

const MAX_ROUNDS = 40;
const count = Number(process.argv[2] ?? 16);

function playMatch(levels) {
  const state = createMatch({ humans: 0, bots: levels.length });
  const bots = levels.map((level) => createBot({ level }));
  const kills = [];
  while (state.phase !== PHASE.MATCH_OVER && state.round <= MAX_ROUNDS) {
    const t = state.phaseTick;
    for (const e of step(state, bots.map((bot, i) => bot(state, i)))) if (e.type === 'eliminated') kills.push({ ...e, t });
  }
  return { state, kills };
}

for (const levels of [
  ['easy', 'normal'], ['normal', 'hard'], ['easy', 'easy'], ['normal', 'normal'], ['hard', 'hard'],
  ['hard', 'easy', 'easy'], ['normal', 'normal', 'normal', 'normal'],
]) {
  const results = Array.from({ length: count }, () => playMatch(levels));
  const rounds = results.map((r) => r.state.round).sort((a, b) => a - b);
  const kills = results.flatMap((r) => r.kills);
  const share = (n) => `${((100 * n) / kills.length).toFixed(1)}%`;
  console.log(`${levels.join(', ')}
  wins ${levels.map((_, p) => results.filter((r) => r.state.winner === p).length).join(' - ')}, unfinished after ${MAX_ROUNDS} rounds ${results.filter((r) => r.state.winner === null).length}
  rounds: median ${rounds[count >> 1]}, longest ${rounds.at(-1)}
  kills: by ghosts ${share(kills.filter((k) => k.ghostRound !== null).length)}, in the first second ${share(kills.filter((k) => k.t < TICK_RATE).length)}`);
}
