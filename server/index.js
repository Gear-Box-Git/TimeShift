// `npm start`: runs the LAN host with the game's files read from this folder.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lanAddresses, startServer as startHost } from './host.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Opens a public file by its URL path, or returns null. Links cannot lead outside the folder. */
async function openFile(name) {
  try {
    const root = await realpath(ROOT);
    const file = await realpath(path.join(root, name));
    if (!file.startsWith(root + path.sep)) return null;
    const info = await stat(file);
    return info.isFile() ? { size: info.size, stream: () => createReadStream(file) } : null;
  } catch {
    return null;
  }
}

export const startServer = (options) => startHost({ openFile, ...options });

async function main() {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`PORT must be a number from 0 to 65535, not "${process.env.PORT}".`);
    process.exit(1);
  }
  try {
    const server = await startServer({ port });
    const addresses = lanAddresses(server.port);
    console.log('Time Shift is running.\n');
    console.log(`  On this computer:  http://localhost:${server.port}`);
    for (const address of addresses) console.log(`  On the network:    ${address}`);
    if (addresses.length === 0) console.log('  No network connection found, so only this computer can play.');
    console.log('\nBoth players open an address above and choose LAN. Press Ctrl+C to stop.');
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Is Time Shift already running?`);
      console.error('Stop the other program, or choose another port, for example: PORT=3001 npm start');
    } else {
      console.error(`Could not start the host: ${error.message}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  await main();
}
