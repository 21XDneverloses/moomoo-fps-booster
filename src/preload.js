'use strict';

// Puts the two modules into the game page before its own scripts run, and
// relays the cap / FPS / match state between the page and the app.

const { contextBridge, ipcRenderer } = require('electron');
const config = ipcRenderer.sendSync('mfo:config');

// The optimizer first, so the pacer finds it on its first frame (either order works).
if (config.optimizer !== false) contextBridge.executeInMainWorld({ func: require('./gameplay-optimizer/optimizer'), args: [config] });
contextBridge.executeInMainWorld({ func: require('./fps-booster/pacer'), args: [config] });

ipcRenderer.on('mfo:cap', (_e, cap, match, alt) => window.postMessage({ __mmc: 'cap', cap, match, alt }, '*'));
ipcRenderer.on('mfo:cfg', (_e, key, value) => window.postMessage({ __mmc: 'cfg', key, value }, '*'));
window.addEventListener('message', (e) => {
  if (e.source !== window || !e.data) return;
  if (e.data.__mmc === 'fps') ipcRenderer.send('mfo:fps', Number(e.data.fps) || 0);
  else if (e.data.__mmc === 'match') ipcRenderer.send('mfo:match', !!e.data.inMatch);
});
