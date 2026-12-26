// How players look and what they are called, everywhere in the interface.

// The colours stay apart in the common forms of colour blindness, and every
// player also has a shape of their own: circle, square, triangle, diamond.
export const COLORS = ['#ffb22e', '#5cb5ff', '#ff7ab8', '#7fe0a0'];

/** @param you the index of the player on this machine, or null */
export function playerName(player, { state, you, status }) {
  if (player === you) return 'You';
  const humans = state?.humans ?? 2;
  if (player < humans) return status.names?.[player] ?? 'Opponent';
  const bots = state.players.length - humans;
  return bots === 1 ? 'AI' : `AI ${player - humans + 1}`;
}
