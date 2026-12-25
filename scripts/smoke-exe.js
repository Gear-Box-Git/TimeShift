// Runs dist/TimeShift.exe on Windows as a player would and checks that its window
// opens, that two LAN players can start a match, and that a second launch reuses
// the running game.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLanSession } from '../src/net/lan-session.js';

const EXE = fileURLToPath(new URL('../dist/TimeShift.exe', import.meta.url));
const URL_BASE = 'http://localhost:3000';

async function waitFor(what, check, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await Promise.resolve().then(check).catch(() => null);
    if (result) {
      console.log(`ok: ${what}`);
      return result;
    }
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await sleep(100);
  }
}

const windowTitles = () => execFileSync('powershell', [
  '-NoProfile', '-Command', '(Get-Process msedge -ErrorAction SilentlyContinue).MainWindowTitle',
]).toString().split(/\r?\n/).filter(Boolean);

const game = spawn(EXE, { stdio: 'inherit' });
const sessions = [];
try {
  const info = await waitFor('the game answers', async () => (await fetch(`${URL_BASE}/api/info`)).json());
  assert.equal(info.game, 'time-shift');
  assert.match(await (await fetch(URL_BASE)).text(), /<title>Time Shift<\/title>/);
  await waitFor('its window opens', () => windowTitles().some((title) => title.includes('Time Shift')));

  for (let i = 0; i < 2; i++) sessions.push(createLanSession({ url: 'ws://localhost:3000/ws', storage: null }));
  await waitFor('two LAN players start a match', () => sessions.map((session) => {
    session.update(performance.now(), [0, 0]);
    return session.view().state?.phase === 'playing';
  }).every(Boolean));

  const [code] = await once(spawn(EXE, { stdio: 'inherit' }), 'exit', { signal: AbortSignal.timeout(20_000) });
  assert.equal(code, 0);
  console.log('ok: a second launch reuses the running game');
  assert.match(execFileSync(EXE, ['--licenses']).toString(), /Node\.js is licensed/);
  console.log('ok: licences are included');
} finally {
  for (const session of sessions) session.destroy();
  game.kill();
}
process.exit(0);
