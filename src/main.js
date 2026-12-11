'use strict';

// Minimal launcher: moomoo.io in a window with only the FPS Booster and the
// Gameplay Optimizer. Settings live in config.json in the app's data folder
// and in the app menu (FPS menu).

const { app, BrowserWindow, Menu, ipcMain, screen, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { applyEngineSwitches, refreshHz } = require('./fps-booster/engine-switches');

app.setName('MooMoo FPS Booster');
if (process.env.MFO_USER_DATA) app.setPath('userData', process.env.MFO_USER_DATA);

const configPath = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULTS = {
  fpsUnlock: true,   // engine switches (restart)
  gpuHighPerf: true, // dedicated GPU on dual-GPU laptops (restart)
  fpsCap: 120,       // match cap, 0 = No Limit
  lobbyCap: 60,
  altCap: 60,        // F8
  gpuBudget: 85,     // No Limit: % of the measured GPU limit
  optimizer: true,   // Gameplay Optimizer on/off (reload)
  lightUI: true,
  hideAds: true,
  renderPct: 100,    // % of full resolution (reload)
};
let config = { ...DEFAULTS };
try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; } catch { /* first run */ }
const saveConfig = () => { try { fs.mkdirSync(path.dirname(configPath()), { recursive: true }); fs.writeFileSync(configPath(), JSON.stringify(config, null, 2)); } catch { /* ignore */ } };

const ENGINE = applyEngineSwitches(app, { fpsUnlock: config.fpsUnlock, gpuHighPerf: config.gpuHighPerf });
if (ENGINE.isWin10 && config.fpsCap === 0 && !config.win10Tuned) { config.fpsCap = 240; config.win10Tuned = true; }

const GAME_URL = process.env.MFO_URL || 'https://moomoo.io/';
let win = null, inMatch = false, usingAlt = false, lastFps = 0;
const activeCap = () => (usingAlt ? config.altCap : inMatch ? config.fpsCap : config.lobbyCap);
const capLabel = (v) => (v > 0 ? `${v} FPS` : 'No Limit');
function renderScale() {
  if (!(config.renderPct < 100)) return 0;
  const sf = (win && screen.getDisplayMatching(win.getBounds()).scaleFactor) || screen.getPrimaryDisplay().scaleFactor || 1;
  return (sf * Math.max(25, config.renderPct)) / 100;
}
const pacerTag = () => `${config.renderPct}|${config.gpuHighPerf ? 1 : 0}`;
const pushCap = () => { if (win) win.webContents.send('mfo:cap', activeCap(), inMatch, usingAlt); updateTitle(); buildMenu(); };
const updateTitle = () => { if (win) win.setTitle(`MooMoo · cap ${capLabel(activeCap())} · ${lastFps} FPS`); };

ipcMain.on('mfo:config', (e) => {
  e.returnValue = { ...config, appPicksCap: true, activeCap: activeCap(), refreshHz: refreshHz(screen, win),
    autoMax: ENGINE.autoMax, pacerTag: pacerTag(), renderScale: renderScale() };
});
ipcMain.on('mfo:fps', (_e, fps) => {
  lastFps = Math.round(Number(fps) || 0); updateTitle();
  if (process.env.MFO_LOG_FPS) console.log('fps', lastFps, 'cap', activeCap(), 'inMatch', inMatch);
});
ipcMain.on('mfo:match', (_e, v) => { if (!!v !== inMatch) { inMatch = !!v; pushCap(); } });

function set(key, value, reload) {
  config[key] = value; saveConfig();
  if (win) win.webContents.send('mfo:cfg', key, value);
  if (reload && win) win.webContents.reload();
  pushCap();
}
function buildMenu() {
  const caps = [0, 60, 120, 144, 165, 240, 360, 500];
  const radio = (key, list, opts = {}) => list.map((v) => ({ label: opts.fmt ? opts.fmt(v) : capLabel(v), type: 'radio', checked: config[key] === v, click: () => set(key, v, opts.reload) }));
  const check = (label, key, opts = {}) => ({ label, type: 'checkbox', checked: !!config[key], click: (i) => set(key, i.checked, opts.reload) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'FPS', submenu: [
      { label: usingAlt ? `Back to main cap (${capLabel(inMatch ? config.fpsCap : config.lobbyCap)})` : `Switch to F8 cap (${capLabel(config.altCap)})`,
        accelerator: 'F8', click: () => { usingAlt = !usingAlt; pushCap(); } },
      { type: 'separator' },
      { label: 'Match cap', submenu: radio('fpsCap', caps) },
      { label: 'Lobby cap', submenu: radio('lobbyCap', caps) },
      { label: 'F8 cap', submenu: radio('altCap', caps.filter((c) => c > 0)) },
      { label: 'GPU Budget (No Limit)', submenu: radio('gpuBudget', [50, 60, 70, 75, 80, 85, 90, 95], { fmt: (v) => v + '%' }) },
      { type: 'separator' },
      check('FPS Unlock (restart)', 'fpsUnlock'),
      check('Dedicated GPU (restart)', 'gpuHighPerf'),
    ] },
    { label: 'Optimizer', submenu: [
      check('Gameplay Optimizer (reloads)', 'optimizer', { reload: true }),
      check('Lighter UI', 'lightUI'),
      check('Hide ads', 'hideAds'),
      { label: 'Render resolution (reloads)', submenu: radio('renderPct', [100, 90, 80, 75, 70, 60, 50], { fmt: (v) => v + '%', reload: true }) },
    ] },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1400, height: 900, backgroundColor: '#000', show: !process.env.MFO_HIDDEN,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false },
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  // The game asks "leave this page?" on close, which Electron silently cancels.
  win.webContents.on('will-prevent-unload', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('did-finish-load', pushCap);
  buildMenu();
  win.loadURL(GAME_URL);
  // Test only (test/smoke.js): after 6 s hide the mock's menu = a match starts.
  if (process.env.MFO_TEST) {
    setTimeout(() => win.webContents.executeJavaScript("document.getElementById('mainMenu').style.display='none'"), 6000);
    setTimeout(() => win.webContents.executeJavaScript('!!window[Symbol.for("mmc.optimizer")]').then((v) => console.log('opt=' + v)), 3000);
    if (!process.env.MFO_INPUT_TEST) setInterval(() => win.webContents.executeJavaScript('window.__frames').then((v) => console.log('frames=' + v)), 1000);
    else setTimeout(async () => {
      const wc = win.webContents, js = (c) => wc.executeJavaScript(c);
      const [f0, m0] = await js('[window.__frames, window.__gameMoves || 0]');
      wc.sendInputEvent({ type: 'mouseDown', x: 300, y: 300, button: 'left', clickCount: 1 });
      let sent = 0; const t0 = Date.now();
      await new Promise((res) => { const iv = setInterval(() => { for (let i = 0; i < 4; i++) { wc.sendInputEvent({ type: 'mouseMove', x: 200 + (sent % 200), y: 300, modifiers: ['leftButtonDown'] }); sent++; } if (Date.now() - t0 > 4000) { clearInterval(iv); res(); } }, 2); });
      const lv = await js('JSON.stringify(window[Symbol.for("mmc.optimizer")] ? window[Symbol.for("mmc.optimizer")].levels() : null)');
      wc.sendInputEvent({ type: 'mouseUp', x: 300, y: 300, button: 'left', clickCount: 1 });
      const [f1, m1] = await js('[window.__frames, window.__gameMoves || 0]');
      console.log(`input sent=${sent} gameGot=${m1 - m0} frames=${f1 - f0}`);
      console.log('levels ' + lv);
    }, 8000);
  }
});
app.on('window-all-closed', () => app.quit());
