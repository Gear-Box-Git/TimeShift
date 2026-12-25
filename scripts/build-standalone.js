// Writes dist/time-shift.html, a single file that plays local matches when opened
// from disk. LAN play needs the server, so it is off there.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage } from './page.js';

const OUTPUT = fileURLToPath(new URL('../dist/time-shift.html', import.meta.url));

const page = await buildPage({ standalone: true });
await mkdir(path.dirname(OUTPUT), { recursive: true });
await writeFile(OUTPUT, page);
console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)} (${Math.round(Buffer.byteLength(page) / 1024)} KB)`);
