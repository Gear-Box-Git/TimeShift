// Starts two copies of the desktop app and plays them against each other as two
// people would: one creates a match, the other finds it in the list and joins.
//   node scripts/test-app.js [path to the installed program]
// Set SCREENSHOTS to a folder to keep pictures of each step.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const program = process.argv[2];
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const apps = [];

async function launch(name) {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'time-shift-'));
  const args = [`--user-data-dir=${profile}`];
  if (process.platform === 'linux') args.push('--no-sandbox'); // containers often run as root
  const app = await electron.launch(program ? { executablePath: program, args } : { cwd: ROOT, args: ['.', ...args] });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.waitForSelector('#play-lan');
  const player = {
    name, app, page, errors, profile,
    state: () => page.evaluate(() => {
      const { state, status, you } = window.__timeShift.session?.view() ?? {};
      return state ? { phase: state.phase, round: state.round, players: state.players.length, facing: state.players[you].facing, kind: status.kind, names: status.names } : null;
    }),
    until: (kind) => page.waitForFunction((k) => window.__timeShift.session?.view().status.kind === k, kind, { timeout: 20_000 }),
    picture: (step) => process.env.SCREENSHOTS && page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${step}.png`) }),
  };
  apps.push(player);
  return player;
}

const ok = (what) => console.log(`ok: ${what}`);

try {
  const [ann, ben] = [await launch('Ann'), await launch('Ben')];
  assert.equal(await ann.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  await ann.page.waitForTimeout(500);
  await ann.picture('1-menu');
  ok('two copies start, each with one window');

  for (const { page, name } of [ann, ben]) {
    await page.click('#play-lan');
    await page.fill('#player-name', name);
  }
  await ann.page.click('#create-match');
  await ann.until('waiting');
  await ann.page.click('#overlay [data-option="AI players:1"]');
  await ben.page.waitForSelector('.game-row:enabled:has-text("Join Ann")', { timeout: 15_000 });
  await ann.picture('2-waiting');
  await ben.picture('3-list');
  ok('the match shows up in the list by itself');

  await ben.page.click('.game-row:has-text("Join Ann")');
  await Promise.all([ann.until('playing'), ben.until('playing')]);
  await ben.page.waitForFunction(() => window.__timeShift.session.view().state?.phase === 'playing');
  const state = await ben.state();
  assert.equal(state.players, 3);
  assert.deepEqual(state.names, ['Ann', 'Ben']);
  const box = await ben.page.locator('#arena').boundingBox();
  await ben.page.mouse.move(box.x + box.width / 2, box.y + 5);
  await ben.page.keyboard.down('KeyA');
  await ben.page.waitForTimeout(700);
  await ben.page.keyboard.up('KeyA');
  assert.notEqual((await ben.state()).facing, state.facing);
  await ben.picture('4-playing');
  ok('joining takes one click, and both are in the same match');

  await ann.page.keyboard.press('Escape');
  await ann.page.click('#overlay-buttons button:has-text("Leave match")');
  await ben.until('ended');
  await ben.page.waitForSelector('#overlay-body:has-text("host closed the match")');
  await ben.picture('5-closed');
  await ben.page.waitForTimeout(1000); // a panel that interrupts play ignores keys at first
  await ben.page.keyboard.press('Escape');
  await ben.page.waitForSelector('#create-match:visible');
  ok('when the host leaves, the other player is told and returns to the list');

  // The other way round, by typing the address in, then closing the window.
  await ben.page.click('#create-match');
  await ben.until('waiting');
  const line = await ben.page.textContent('.address-line').catch(() => '');
  const address = line.match(/[\d.]+(?::\d+)?/)?.[0] ?? '127.0.0.1';
  await ann.page.click('#multiplayer summary');
  await ann.page.fill('#address', address);
  await ann.page.click('#address-form button');
  await Promise.all([ann.until('playing'), ben.until('playing')]);
  ok(`joining by address works too (${address})`);
  await ann.app.close();
  await ben.until('waiting');
  ok('closing the window leaves the match at once');

  for (const { name, errors } of apps) assert.deepEqual(errors, [], name);
} finally {
  for (const { app, profile } of apps) {
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}
process.exit(0);
