// Writes dist/TimeShift.exe for 64-bit Windows. Runs on any system: it takes the
// official Windows build of the Node.js version running this script and embeds the
// game in it (https://nodejs.org/api/single-executable-applications.html).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { buildPage } from './page.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORK = path.join(ROOT, 'dist', 'exe');
const OUTPUT = path.join(ROOT, 'dist', 'TimeShift.exe');
// Node runs the resource NODE_SEA_BLOB when the digit after this marker is 1.
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:';
const RT_RCDATA = 10;
const RT_VERSION = 16;
const ENGLISH_US = { lang: 1033, codepage: 1200 };

/** Tries again when the server or the connection fails, but not when the file is missing. */
async function download(url, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const response = await fetch(url);
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      problem = new Error(`${url}: HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) attempt = attempts;
    } catch (error) {
      problem = new Error(`${url}: ${error.message}`, { cause: error });
    }
    if (attempt >= attempts) throw problem;
    await sleep(1000 * 2 ** attempt);
  }
}

async function downloadNode() {
  const base = `https://nodejs.org/dist/${process.version}`;
  const cached = path.join(WORK, `node-${process.version}-win-x64.exe`);
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString();
  const expected = sums.match(/^([0-9a-f]{64}) {2}win-x64\/node\.exe$/m)?.[1];
  const matches = (data) => createHash('sha256').update(data).digest('hex') === expected;
  const existing = await readFile(cached).catch(() => null);
  if (existing && matches(existing)) return existing;
  const node = await download(`${base}/win-x64/node.exe`);
  if (!matches(node)) throw new Error('The downloaded node.exe does not match its published checksum');
  await writeFile(cached, node);
  return node;
}

/**
 * Embeds the game in Node's program, with its own icon and name. This drops Node's
 * signature, which any change makes invalid.
 */
async function embed(node, blob) {
  const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const executable = NtExecutable.from(node, { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);

  const icon = Data.IconFile.from(await readFile(path.join(ROOT, 'assets', 'icon.ico')));
  const [group] = Resource.IconGroupEntry.fromEntries(resources.entries);
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries, group.id, group.lang, icon.icons.map((item) => item.data),
  );

  for (const old of Resource.VersionInfo.fromEntries(resources.entries)) {
    resources.removeResourceEntry(RT_VERSION, 1, old.lang);
  }
  const info = Resource.VersionInfo.createEmpty();
  info.lang = ENGLISH_US.lang;
  info.setFileVersion(version);
  info.setProductVersion(version);
  info.setStringValues(ENGLISH_US, {
    ProductName: 'Time Shift',
    FileDescription: 'Time Shift', // the name in Task Manager and the firewall prompt
    InternalName: 'TimeShift',
    OriginalFilename: 'TimeShift.exe',
  });
  info.outputToResourceEntries(resources.entries);

  resources.replaceResourceEntry({
    type: RT_RCDATA, id: 'NODE_SEA_BLOB', lang: ENGLISH_US.lang, codepage: 0,
    bin: blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.length),
  });

  resources.outputResource(executable);
  const output = Buffer.from(executable.generate());
  const fuse = output.indexOf(FUSE) + FUSE.length;
  if (fuse < FUSE.length || output.indexOf(FUSE, fuse) !== -1 || output[fuse] !== 0x30) {
    throw new Error(`Node.js ${process.version} does not have the expected fuse`);
  }
  output[fuse] = 0x31;
  return output;
}

async function buildBlob() {
  const files = {
    main: path.join(WORK, 'main.cjs'),
    page: path.join(WORK, 'index.html'),
    licenses: path.join(WORK, 'licenses.txt'),
    blob: path.join(WORK, 'game.blob'),
    config: path.join(WORK, 'sea.json'),
  };
  await build({
    entryPoints: [path.join(ROOT, 'server', 'windows.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    // Optional native speed-ups of ws, which works without them.
    external: ['bufferutil', 'utf-8-validate'],
    outfile: files.main,
    logLevel: 'warning',
  });
  await writeFile(files.page, await buildPage({ standalone: false }));
  await writeFile(files.licenses, [
    'Time Shift includes Node.js and ws.\n\n== Node.js ==\n',
    await download(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`),
    '\n== ws ==\n',
    await readFile(path.join(ROOT, 'node_modules', 'ws', 'LICENSE')),
  ].join('\n'));
  // The blob records these paths. Relative ones make every machine build the same file.
  await writeFile(files.config, JSON.stringify({
    main: 'main.cjs',
    output: 'game.blob',
    disableExperimentalSEAWarning: true,
    assets: { 'index.html': 'index.html', 'licenses.txt': 'licenses.txt' },
  }));
  execFileSync(process.execPath, ['--experimental-sea-config', 'sea.json'], { cwd: WORK, stdio: 'inherit' });
  return readFile(files.blob);
}

await mkdir(WORK, { recursive: true });
const [node, blob] = await Promise.all([downloadNode(), buildBlob()]);
const program = await embed(node, blob);
await writeFile(OUTPUT, program);
console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)}, SHA-256 ${createHash('sha256').update(program).digest('hex')}`);
