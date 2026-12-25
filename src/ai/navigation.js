// Ways around the walls for AI players: the arena as a grid of cells, and for a
// goal the walking distance from every cell to it.
import { ARENA, PLAYER_RADIUS, SCALE } from '../sim/index.js';

const CELL = 20 * SCALE;
const COLUMNS = Math.ceil(ARENA.width / CELL);
const ROWS = Math.ceil(ARENA.height / CELL);
const STEPS = [[1, 0, 5], [0, 1, 5], [-1, 0, 5], [0, -1, 5], [1, 1, 7], [-1, 1, 7], [-1, -1, 7], [1, -1, 7]];

/** Whether a square reaching `margin` from (x, y) touches a wall or the arena's edge. */
export function blocked(x, y, margin) {
  if (x < margin || y < margin || x > ARENA.width - margin || y > ARENA.height - margin) return true;
  return ARENA.walls.some((w) => x + margin > w.x0 && x - margin < w.x1 && y + margin > w.y0 && y - margin < w.y1);
}

const centreOf = (column, row) => ({ x: (column + 0.5) * CELL, y: (row + 0.5) * CELL });
const cellOf = ({ x, y }) => [Math.floor(x / CELL), Math.floor(y / CELL)];

const open = [];
for (let row = 0; row < ROWS; row++) {
  for (let column = 0; column < COLUMNS; column++) {
    const { x, y } = centreOf(column, row);
    open.push(!blocked(x, y, PLAYER_RADIUS));
  }
}
const isOpen = (column, row) => column >= 0 && row >= 0 && column < COLUMNS && row < ROWS && open[row * COLUMNS + column];

// neighbours[cell]: [cell, cost] pairs. A diagonal step may not cut a corner.
const neighbours = open.map((_, cell) => {
  const [column, row] = [cell % COLUMNS, Math.floor(cell / COLUMNS)];
  return STEPS
    .filter(([dx, dy]) => isOpen(column + dx, row + dy) && isOpen(column + dx, row) && isOpen(column, row + dy))
    .map(([dx, dy, cost]) => [cell + dy * COLUMNS + dx, cost]);
});

/**
 * Returns a function from a position to the point to walk towards next, or null
 * if the goal cannot be reached.
 */
export function findWay(goal) {
  const [goalColumn, goalRow] = cellOf(goal);
  if (!isOpen(goalColumn, goalRow)) return null;
  const start = goalRow * COLUMNS + goalColumn;
  const distance = new Array(open.length).fill(Infinity);
  distance[start] = 0;
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const [next, cost] of neighbours[queue[i]]) {
      if (distance[queue[i]] + cost >= distance[next]) continue;
      distance[next] = distance[queue[i]] + cost;
      queue.push(next);
    }
  }
  return (from) => {
    const [column, row] = cellOf(from);
    const cell = row * COLUMNS + column;
    if (distance[cell] <= 7) return goal;
    // Beside a wall a player can stand in a cell whose centre is closed.
    const options = open[cell] ? neighbours[cell].map(([next]) => next)
      : STEPS.map(([dx, dy]) => cell + dy * COLUMNS + dx).filter((next) => open[next]);
    let best = null;
    for (const next of options) if (best === null || distance[next] < distance[best]) best = next;
    return best === null ? goal : centreOf(best % COLUMNS, Math.floor(best / COLUMNS));
  };
}
