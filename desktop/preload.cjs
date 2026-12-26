// Everything the page may ask of the app, as window.desktop.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /** { name, fullscreen }: a suggested player name, and how the window starts. */
  info: () => ipcRenderer.invoke('info'),
  /** Resolves to { port, visible, addresses }. */
  startHost: (name) => ipcRenderer.invoke('start-host', name),
  stopHost: () => ipcRenderer.invoke('stop-host'),
  startSearch: () => ipcRenderer.send('start-search'),
  stopSearch: () => ipcRenderer.send('stop-search'),
  onGames: (listener) => { ipcRenderer.on('games', (_, games) => listener(games)); },
  setFullscreen: (value) => ipcRenderer.send('set-fullscreen', value),
  onFullscreen: (listener) => { ipcRenderer.on('fullscreen', (_, value) => listener(value)); },
  quit: () => ipcRenderer.send('quit'),
});
