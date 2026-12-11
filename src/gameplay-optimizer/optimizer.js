'use strict';

// Gameplay Optimizer (runs in the game page's main world).
//
// Taken from MooMoo Client 1.0.31 (src/preload.js: "Strict auto", "Task
// Yield", "Mouse batching", "Lower render resolution", "Lighter UI").
//
// What it does, all automatic:
//   1. Network and input before extra frames ("Task Yield"). With FPS unlock
//      the engine runs thousands of empty frames a second between game
//      frames, and while mouse input keeps arriving Chromium runs those ahead
//      of ordinary tasks: the game's network messages and timers could wait
//      100-500 ms (the "freeze" and jumping ping while you hold a button and
//      move). The optimizer hands the main thread to waiting tasks after every
//      drawn game frame and at least every 8 / 4 / 2 ms, and at once when a
//      click or key is waiting (isInputPending), where that can't delay a frame.
//      NEEDS the FPS Booster's pacer: it only runs inside the pacer's empty
//      frames (window[Symbol.for('mmc.optimizer')].nextFrame).
//   2. Held-mouse batching. While a mouse button is held over the game, the
//      game gets at most one mouse move per drawn game frame (moves at least
//      0 / 2 / 4 ms apart, never more than 8 ms). The game only stores the
//      pointer from a move, so nothing it sends changes; the position it
//      reads is at most one frame older. Clicks, presses, releases, moves
//      with no button held and moves over menus are never touched.
//      Uses the pacer's per-frame hook; without the pacer it falls back to
//      "one move per 4 ms".
//   3. Strict auto levels (0-3 each for yield and batching): raised at the
//      first sign of trouble (a task waited >= 20 ms, a long task > 50 ms,
//      held moves arriving faster than game frames), lowered one step after
//      5 calm seconds in a row.
//   4. Optional page-only extras (cfg): lightUI (no CSS animations, shadows,
//      blur), hideAds (CSS hides the game's ad slots), renderScale (draw the
//      game at a lower devicePixelRatio; the game reads it with its own
//      "native resolution" setting, which this turns on).
//
// Use with contextBridge.executeInMainWorld({ func: optimizer, args: [cfg] })
// from a preload script, before the pacer and before the game's scripts.
//
// cfg (all optional): lightUI true, hideAds true, renderScale 0 (0 = leave
// devicePixelRatio alone; e.g. 1.5 on a 2x screen = 75%), zoom 100.
//
// It never touches the game's WebSocket and sends nothing to the game server.
// It drops some held-button mousemove events before the game sees them (2.)
// and, if renderScale > 0, overrides window.devicePixelRatio (4.).

module.exports = function optimizer(cfg) {
  'use strict';
  cfg = cfg || {};
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.__mmc === 'cfg') {
      cfg[e.data.key] = e.data.value;
      if (e.data.key === 'lightUI' || e.data.key === 'hideAds') applyStyles();
    }
  });

  const OPT = Symbol.for('mmc.optimizer');
  const FRAME_HOOKS = Symbol.for('mmc.frameHooks');
  if (!window[FRAME_HOOKS]) window[FRAME_HOOKS] = [];

  // ---- Strict auto levels ----
  const AUTO = { yieldLvl: 1, batchLvl: 0, calm: 0, raisedAt: 0, why: '' };
  const YIELD_MS = [Infinity, 8, 4, 2], BATCH_GAP = [0, 0, 2, 4];
  let buttons = 0, busyAt = -1e9;
  function autoRaise(why, yieldTo, batchTo) {
    const now = performance.now();
    if (now - AUTO.raisedAt < 250) { AUTO.calm = 0; return; }   // one step per burst
    const step = (cur, to) => Math.min(3, to === '+' ? Math.max(1, cur + 1) : Math.max(cur, to || 0));
    const y = Math.max(1, step(AUTO.yieldLvl, yieldTo)), b = step(AUTO.batchLvl, batchTo);
    AUTO.calm = 0;
    if (y === AUTO.yieldLvl && b === AUTO.batchLvl) return;
    AUTO.yieldLvl = y; AUTO.batchLvl = b; AUTO.raisedAt = now; AUTO.why = why;
  }

  // Per-second numbers for the calm check.
  const sec = { heldMoves: 0, frames: 0, taskMax: 0, longN: 0, gapMax: 0 };
  let heldMovesTotal = 0;

  // How late a task posted to the page's own queue runs (the page being busy).
  {
    const mc = new MessageChannel();
    let sentAt = 0;
    mc.port1.onmessage = () => {
      const w = performance.now() - sentAt;
      sec.taskMax = Math.max(sec.taskMax, w);
      if (w >= 30) busyAt = Math.max(busyAt, performance.now() - w);
      if (w >= 20) autoRaise('stall', '+', buttons ? '+' : 0);
    };
    setInterval(() => { sentAt = performance.now(); mc.port2.postMessage(0); }, 50);
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) { sec.longN++; busyAt = Math.max(busyAt, e.startTime + e.duration); autoRaise('longtask', '+', buttons ? '+' : 0); }
      }).observe({ type: 'longtask', buffered: false });
    } catch (e) { /* not available */ }
  }

  // ---- Held-mouse batching ----
  let moveGivenThisFrame = false, moveGivenAt = 0, havePacerFrames = false;
  const gameArea = (t) => !!t && (t.id === 'touch-controls-fullscreen' || t.id === 'gameCanvas');
  const held = (b) => { buttons = b; };
  window.addEventListener('mousemove', (e) => {
    if (e.buttons !== buttons) held(e.buttons);
    if (!e.buttons || !gameArea(e.target)) return;
    sec.heldMoves++; heldMovesTotal++;
    const lvl = AUTO.batchLvl;
    if (!lvl) return;
    const now = performance.now(), since = now - moveGivenAt;
    // Without the pacer there is no game-frame signal: one move per 4 ms.
    const sameFrame = havePacerFrames ? moveGivenThisFrame : since < 4;
    if ((sameFrame || since < BATCH_GAP[lvl]) && since < 8) { e.stopImmediatePropagation(); return; }
    moveGivenThisFrame = true; moveGivenAt = now;
  }, { capture: true, passive: true });
  window.addEventListener('mousedown', (e) => held(e.buttons), { capture: true, passive: true });
  window.addEventListener('mouseup', (e) => held(e.buttons), { capture: true, passive: true });
  window.addEventListener('blur', () => held(0));

  // ---- Per drawn game frame (called by the pacer) ----
  let qAt = 0, qMoves = 0, qFrames = 0, gameFrames = 0, lastFrameAt = 0, sliceDue = false;
  window[FRAME_HOOKS].push((t) => {
    havePacerFrames = true;
    moveGivenThisFrame = false;   // the game may take one more mouse move
    gameFrames++; sec.frames++; sliceDue = true;
    if (lastFrameAt) sec.gapMax = Math.max(sec.gapMax, t - lastFrameAt);
    lastFrameAt = t;
    // Quick check every 250 ms: held moves outrunning the game's frames.
    if (t - qAt >= 250) {
      const m = heldMovesTotal - qMoves, f = gameFrames - qFrames;
      qAt = t; qMoves = heldMovesTotal; qFrames = gameFrames;
      if (m > 25 && m > f) autoRaise('input', 1, 1);
    }
  });

  // ---- Calm check, once a second ----
  setInterval(() => {
    const flood = sec.heldMoves > 100 && sec.heldMoves > sec.frames;
    if (flood) autoRaise('input', 1, 1);
    // Frame gaps only count while game frames are coming at all (not on a
    // menu sleeping at a low cap or with no pacer).
    const gapBad = sec.frames > 30 && sec.gapMax >= 40;
    const calm = sec.taskMax < 10 && sec.longN === 0 && !gapBad && !flood;
    AUTO.calm = calm ? AUTO.calm + 1 : 0;
    if (AUTO.calm >= 5 && (AUTO.yieldLvl > 1 || AUTO.batchLvl)) {
      AUTO.calm = 0;
      if (AUTO.yieldLvl > 1) AUTO.yieldLvl--;
      if (AUTO.batchLvl) AUTO.batchLvl--;
      if (AUTO.yieldLvl <= 1 && !AUTO.batchLvl) AUTO.why = '';
    }
    sec.heldMoves = sec.frames = sec.taskMax = sec.longN = sec.gapMax = 0;
  }, 1000);

  // ---- Task Yield: called by the pacer for each empty engine frame ----
  const yieldPort = new MessageChannel();
  let yieldCb = null, lastYield = 0, hopAt = 0, hopEst = 1;
  const nativeRAF = window.requestAnimationFrame.bind(window);
  yieldPort.port1.onmessage = () => {
    const took = performance.now() - hopAt;
    hopEst = took > hopEst ? took : hopEst * 0.95 + took * 0.05;
    const cb = yieldCb; yieldCb = null; if (cb) nativeRAF(cb);
  };
  const sched = navigator.scheduling;
  // Discrete input only (clicks, keys); moves are batched instead.
  const ipOpts = { includeContinuous: false };
  // slack = ms until the next game frame is due. Returns true if it took the
  // frame request (it will ask for the next engine frame itself).
  function nextFrame(tick, slack, info) {
    if (yieldCb) return false;
    const now = performance.now(), lvl = AUTO.yieldLvl;
    const refresh = (info && info.refresh) || 60, pace = (info && info.pace) || 0, fps = (info && info.fps) || 0;
    const roomy = slack > Math.max(1, hopEst * 1.5 + 0.5);
    // After a real stall (level 2+) network and input go first, but never
    // while the game is already at or below the screen's refresh rate.
    const strict = lvl >= 2 && !(fps && fps < refresh * 1.1);
    // Above 2x refresh there is never 1 ms to spare, so tasks get a turn at
    // least every 4 ms regardless.
    const fast = pace > 2 * refresh + 1;
    let why = 0;
    if (sliceDue && (roomy || strict)) why = 1;
    else if (now - lastYield >= (fast ? Math.min(4, YIELD_MS[lvl]) : YIELD_MS[lvl]) && (roomy || strict || fast)) why = 2;
    else if (roomy && sched && sched.isInputPending && sched.isInputPending(ipOpts)) why = 3;
    if (!why) return false;
    sliceDue = false; lastYield = now; hopAt = now; yieldCb = tick; yieldPort.port2.postMessage(0);
    return true;
  }

  window[OPT] = { nextFrame, busyAt: () => busyAt, levels: () => ({ yield: AUTO.yieldLvl, batch: AUTO.batchLvl, why: AUTO.why }) };

  // ---- Lower render resolution ----
  // The game sizes its canvases from devicePixelRatio when its "native
  // resolution" setting is on. With page zoom the browser's own value already
  // includes the zoom; this keeps the same pixels-per-screen-pixel at any zoom.
  if (cfg.renderScale > 0) {
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      get: () => cfg.renderScale * ((Number(cfg.zoom) || 100) / 100),
    });
    try { localStorage.setItem('native_resolution', 'true'); } catch (e) { /* ignore */ }
  }

  // ---- Lighter UI and ad hiding: style sheets switched on/off live ----
  const lightStyle = document.createElement('style');
  lightStyle.textContent = '*,*::before,*::after{animation:none!important;backdrop-filter:none!important;' +
    '-webkit-backdrop-filter:none!important;box-shadow:none!important;text-shadow:none!important;transition:none!important}';
  const adStyle = document.createElement('style');
  adStyle.textContent = 'ins.adsbygoogle,iframe[src*="doubleclick"],iframe[src*="googlesyndication"],' +
    '[id^="google_ads"],#adCard,#promoImgHolder{display:none!important}';
  function applyStyles() {
    lightStyle.disabled = cfg.lightUI === false;
    adStyle.disabled = cfg.hideAds === false;
  }
  const addStyles = () => {
    const parent = document.head || document.documentElement;
    parent.appendChild(lightStyle); parent.appendChild(adStyle);
    applyStyles();
  };
  if (document.documentElement) addStyles();
  else document.addEventListener('DOMContentLoaded', addStyles, { once: true });
};
