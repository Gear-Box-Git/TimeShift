// Bundles the game into dist/time-shift.html, a single file that plays local
// matches when opened from disk. LAN play needs the server, so it is off there.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUTPUT = path.join(ROOT, 'dist', 'time-shift.html');

async function bundle(entry, options = {}) {
  const { outputFiles } = await build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    minify: true,
    write: false,
    target: 'es2022',
    logLevel: 'warning',
    ...options,
  });
  return outputFiles[0].text.trim();
}

/** Replaces the single match of `pattern`; anything else means index.html has changed shape. */
function replaceOnce(html, pattern, replacement, what) {
  const found = html.match(new RegExp(pattern, 'gi')) ?? [];
  if (found.length !== 1) throw new Error(`Expected one ${what} in index.html, found ${found.length}`);
  return html.replace(found[0], () => replacement); // a function, so "$&" in code stays literal
}

const html = await readFile(path.join(ROOT, 'index.html'), 'utf8');
// With one output file, esbuild also inlines the dynamic import of lan-session.js.
const script = await bundle('src/client/main.js', { format: 'iife' });
const style = await bundle('style.css');

// An HTML parser ends or changes an inline script at these, even inside strings.
const safeScript = script.replace(/<(?=\/script|script|!--)/gi, '\\x3C');
const safeStyle = style.replace(/<(?=\/style)/gi, '\\3C ');

let page = replaceOnce(html, '<link\\b[^>]*\\bhref="[./]*style\\.css"[^>]*>', `<style>${safeStyle}</style>`, 'link to style.css');
page = replaceOnce(
  page,
  '<script\\b[^>]*\\bsrc="[./]*src/client/main\\.js"[^>]*>\\s*</script>',
  '',
  'script for src/client/main.js',
);
const leftover = page.match(/<(?:script|link|img|audio|source)\b[^>]*\b(?:src|href)="(?!data:)[^"]*"/i);
if (leftover) throw new Error(`Not self-contained: ${leftover[0]}`);
// Added at the end of the body, because a classic script runs where it stands.
page = replaceOnce(page, '</body>', `<script>globalThis.TIME_SHIFT_STANDALONE = true;\n${safeScript}</script>\n</body>`, 'closing body tag');

await mkdir(path.dirname(OUTPUT), { recursive: true });
await writeFile(OUTPUT, page);
console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)} (${Math.round(Buffer.byteLength(page) / 1024)} KB)`);
