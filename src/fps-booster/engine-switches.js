'use strict';

// FPS Booster, part 1 of 2: the browser engine switches (Electron main process).
//
// These remove Chromium's vsync / 60 Hz limit, so requestAnimationFrame fires
// as fast as frames can be drawn. They can only be set before the app is
// ready, so changing them needs an app restart.
//
// Call applyEngineSwitches(app, opts) at the very top of your main process,
// before app.whenReady().
//
//   opts.fpsUnlock   (default true)  the two switches that lift the frame limit
//   opts.gpuHighPerf (default true)  ask for the dedicated GPU on dual-GPU laptops
//
// Returns { unlocked, isWin10, autoMax } for the page pacer (see pacer.js).

function applyEngineSwitches(app, opts = {}) {
  const os = require('os');
  const isWin = process.platform === 'win32';
  const winBuild = isWin ? Number(String(os.release()).split('.')[2]) || 0 : 0;
  // Windows 10 (build < 22000) has the older presentation path: an uncapped,
  // vsync-off, zero-copy setup plus a flood of held-button mouse input makes
  // presents stall (jitter, short freezes while dragging). It gets the safer
  // setup below and a lower top speed for No Limit.
  const isWin10 = isWin && winBuild > 0 && winBuild < 22000;
  const unlocked = opts.fpsUnlock !== false;

  if (unlocked) {
    app.commandLine.appendSwitch('disable-frame-rate-limit');
    app.commandLine.appendSwitch('disable-gpu-vsync');
  }
  // Forcing blocklisted GPU drivers and zero-copy uploads helps on macOS but
  // is a known source of stalls on Windows drivers.
  if (!isWin) {
    app.commandLine.appendSwitch('ignore-gpu-blocklist');
    app.commandLine.appendSwitch('enable-zero-copy');
  }
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  if (opts.gpuHighPerf !== false) app.commandLine.appendSwitch('force_high_performance_gpu');
  // Keep the game running at full speed when the window is behind another one.
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

  return { unlocked, isWin10, autoMax: isWin10 ? 500 : 2000 };
}

// The screen's refresh rate (Hz) for a window; the pacer never paces below it.
function refreshHz(screen, win) {
  try {
    const d = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    const hz = Math.round(d.displayFrequency || 0);
    return hz >= 30 && hz <= 1000 ? hz : 60;
  } catch { return 60; }
}

module.exports = { applyEngineSwitches, refreshHz };
