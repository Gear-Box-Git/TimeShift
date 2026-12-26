// Entry point of TimeShift.exe: runs the LAN host from files embedded in the
// program and opens the game in a window of its own. See scripts/build-exe.js.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { getAsset } from 'node:sea';
import { Readable } from 'node:stream';
import { lanAddresses, startServer } from './host.js';

const FIRST_PORT = 3000;
const PORTS_TO_TRY = 10;

const page = Buffer.from(getAsset('index.html'));

async function openFile(name) {
  return name === '/index.html' ? { size: page.length, stream: () => Readable.from([page]) } : null;
}

async function isTimeShift(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/info`, { signal: AbortSignal.timeout(1000) });
    return (await response.json()).game === 'time-shift';
  } catch {
    return false;
  }
}

/** Edge ships with Windows and can show a page without browser controls. */
function openWindow(url) {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean)
    .map((folder) => path.join(folder, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find((file) => existsSync(file));
  const [command, args] = edge
    ? [edge, [`--app=${url}`, '--window-size=1280,800']]
    : ['explorer.exe', [url]]; // the default browser
  spawn(command, args, { detached: true, stdio: 'ignore' })
    .on('error', () => console.log(`Could not open a window. Open ${url} in a browser.`))
    .unref();
}

/** Returns the running host, or null if the game was already open. */
async function startOnFreePort() {
  for (let port = FIRST_PORT; port < FIRST_PORT + PORTS_TO_TRY; port++) {
    try {
      return await startServer({ openFile, port });
    } catch (error) {
      // Windows reports EACCES for ports that it keeps for itself.
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
      if (await isTimeShift(port)) {
        openWindow(`http://localhost:${port}`);
        return null;
      }
    }
  }
  throw new Error(`ports ${FIRST_PORT} to ${FIRST_PORT + PORTS_TO_TRY - 1} are all in use`);
}

async function main() {
  if (process.argv.includes('--licenses')) {
    console.log(getAsset('licenses.txt', 'utf8'));
    return;
  }
  const server = await startOnFreePort();
  if (!server) return;
  const url = `http://localhost:${server.port}`;
  console.log('TIME SHIFT\n');
  console.log('Keep this window open while you play. Close it to quit.\n');
  console.log(`  On this computer:        ${url}`);
  for (const address of lanAddresses(server.port)) console.log(`  On the other computer:   ${address}`);
  console.log('\nFor LAN play, the other computer only needs a browser. If Windows asks,');
  console.log('allow access on private networks.');
  openWindow(url);
}

main().catch((error) => {
  console.error(`Time Shift could not start: ${error.message}`);
  console.error('Press Enter to close.');
  process.stdin.once('data', () => process.exit(1));
});
