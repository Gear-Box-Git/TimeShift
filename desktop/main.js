// The desktop app: one window that shows the game, plus what a page cannot do
// itself, which is hosting a match and finding matches on the network.
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, net, protocol, session } from 'electron';
import { announceMatch, findMatches, lanAddresses } from '../server/discovery.js';
import { startServer } from '../server/host.js';
import { APP_ORIGIN, cleanName, DEFAULT_PORT, LAN_HUMANS } from '../src/net/protocol.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ICON = path.join(ROOT, 'assets', 'icon.ico');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

let window = null;
let hosted = null; // { server, announcement } while this computer hosts a match
let search = null;
let settings = { fullscreen: true };

// The game's files get an origin of their own, which hosts recognise.
const APP_URL = new URL(APP_ORIGIN);
protocol.registerSchemesAsPrivileged([
  { scheme: APP_URL.protocol.slice(0, -1), privileges: { standard: true, supportFetchAPI: true } },
]);
// Matches are on the local network by nature; Chromium would ask or refuse.
app.commandLine.appendSwitch('disable-features', 'LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets');

function serveFiles() {
  protocol.handle(APP_URL.protocol.slice(0, -1), (request) => {
    const { host, pathname } = new URL(request.url);
    const isPublic = pathname === '/index.html' || pathname === '/style.css' || pathname.startsWith('/src/');
    const file = path.join(ROOT, decodeURIComponent(pathname));
    if (host !== APP_URL.host || !isPublic || !file.startsWith(ROOT)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

// ---- Hosting and finding matches --------------------------------------------

async function startHost(name) {
  await stopHost();
  const start = (port) => startServer({ port });
  // The fixed port lets others type in just the address; any other works as well.
  const server = await start(DEFAULT_PORT).catch(() => start(0));
  const describe = () => ({
    name: cleanName(name), port: server.port, people: server.matchHost.people, seats: LAN_HUMANS,
  });
  const announcement = await announceMatch({ describe }).catch(() => null);
  hosted = { server, announcement };
  const suffix = server.port === DEFAULT_PORT ? '' : `:${server.port}`;
  return {
    port: server.port,
    visible: announcement !== null,
    addresses: lanAddresses().map((address) => address + suffix),
  };
}

async function stopHost() {
  const old = hosted;
  hosted = null;
  old?.announcement?.close();
  await old?.server.close();
}

function stopSearch() {
  search?.stop();
  search = null;
}

function startSearch() {
  stopSearch();
  search = findMatches({ onChange: (games) => window?.webContents.send('games', games) });
}

// ---- Window ------------------------------------------------------------------

function setFullscreen(value) {
  settings.fullscreen = value;
  window.setFullScreen(value);
  writeFile(settingsFile(), JSON.stringify(settings)).catch(() => {}); // only a preference
}

function openWindow() {
  window = new BrowserWindow({
    title: 'Time Shift',
    icon: ICON,
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    fullscreen: settings.fullscreen,
    backgroundColor: '#0e0f10',
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'desktop', 'preload.cjs'),
      spellcheck: false, // it would download dictionaries
      backgroundThrottling: false, // a LAN match goes on behind other windows
    },
  });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { window = null; });
  const { webContents } = window;
  window.on('enter-full-screen', () => webContents.send('fullscreen', true));
  window.on('leave-full-screen', () => webContents.send('fullscreen', false));
  // This window shows the game and nothing else.
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.session.setPermissionRequestHandler((_, permission, answer) => answer(false));
  webContents.on('before-input-event', (event, { type, key, alt, isAutoRepeat }) => {
    if (type !== 'keyDown' || isAutoRepeat || !(key === 'F11' || (alt && key === 'Enter'))) return;
    event.preventDefault();
    setFullscreen(!window.isFullScreen());
  });
  window.loadURL(`${APP_ORIGIN}/index.html`);
}

/** The name from the system account, as a first suggestion. */
function suggestedName() {
  try {
    return cleanName(os.userInfo().username);
  } catch {
    return '';
  }
}

ipcMain.handle('info', () => ({ name: suggestedName(), fullscreen: window.isFullScreen() }));
ipcMain.handle('start-host', (_, name) => startHost(name));
ipcMain.handle('stop-host', stopHost);
ipcMain.on('start-search', startSearch);
ipcMain.on('stop-search', stopSearch);
ipcMain.on('set-fullscreen', (_, value) => setFullscreen(Boolean(value)));
ipcMain.on('quit', () => window?.close());

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  Menu.setApplicationMenu(null);
  app.whenReady().then(async () => {
    settings = { ...settings, ...await readFile(settingsFile(), 'utf8').then(JSON.parse).catch(() => ({})) };
    serveFiles();
    await session.defaultSession.setProxy({ mode: 'direct' }); // matches are on this network
    openWindow();
  });
  app.on('window-all-closed', () => {
    stopSearch();
    stopHost().finally(() => app.quit()); // the other player hears that the match is over
  });
} else {
  app.quit();
}
