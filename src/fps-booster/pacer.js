'use strict';

// FPS Booster, part 2 of 2: the frame pacer (runs in the game page's main world).
//
// Taken from MooMoo Client 1.0.31 (src/preload.js, "Game loop with an
// optional FPS cap" and "Unlimited that never outruns the graphics card").
//
// What it does:
//   - The game assigns window.requestAnimFrame for its main loop only. This
//     hands it a scheduler that draws a game frame at most `cap` times a
//     second (0 = No Limit) and always waits for a real browser frame.
//   - Never two game frames in the same millisecond (the game times with
//     Date.now(), so the second one would be the same picture).
//   - Skipped engine frames change one nearly invisible pixel, so Chromium's
//     uncapped frame clock does not idle back to ~60 FPS.
//   - Caps of ~60 and lower (lobby) sleep on a timer instead of spinning.
//   - No Limit learns the GPU's limit on the main menu (a 2-3 s climb, at
//     most every 10 minutes), stores it in localStorage 'mmc_gpu1', and in a
//     match runs at GPU Budget % of it, inside 200..600-700 FPS. A frame
//     pile-up in a match lowers the limit.
//   - Stall Guard: fixed caps above 120 also back off when frames pile up.
//   - Match / lobby detection (the game hides #mainMenu while you play).
//
// Use with Electron's contextBridge.executeInMainWorld({ func: pacer, args: [cfg] })
// from a preload script, before the game's scripts run. The function is
// serialized, so it must stay self-contained (no require, no outer variables).
//
// cfg (all optional):
//   fpsCap 120      cap in a match, 0 = No Limit
//   lobbyCap 60     cap on the main menu / death screen
//   altCap 60       cap that F8 switches to (the app sends it, see below)
//   gpuBudget 85    No Limit runs at this % of the measured GPU limit (50-95)
//   refreshHz 60    the screen's refresh rate (engine-switches.js refreshHz)
//   autoMax 2000    the platform's top speed (500 on Windows 10)
//   pacerTag ''     forget the learned limit when this text changes (e.g. render % + GPU)
//
// Messages (window.postMessage, same window):
//   in  { __mmc: 'cap', cap, match, alt }   switch cap live (lobby/match/F8)
//   in  { __mmc: 'cfg', key, value }        live setting change (fpsCap, lobbyCap, gpuBudget...)
//   out { __mmc: 'fps', fps }               once a second
//   out { __mmc: 'match', inMatch }         when the player enters / leaves a match
//
// Hooks for other modules (all optional):
//   window[Symbol.for('mmc.frameHooks')]  array of fn(t): called after every drawn game frame
//   window[Symbol.for('mmc.optimizer')]   { nextFrame(tick, slack, info) -> bool, busyAt() }
//                                         from gameplay-optimizer/optimizer.js
//
// It never touches the game's WebSocket and sends nothing to the game server.
// Note: the requestAnimFrame getter is a change to the page the game could
// detect if it ever probes for it (same as in the full client).

module.exports = function pacer(cfg) {
  'use strict';
  cfg = cfg || {};

  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.__mmc === 'cfg') cfg[e.data.key] = e.data.value;
  });

  const OPT = Symbol.for('mmc.optimizer');
  const FRAME_HOOKS = Symbol.for('mmc.frameHooks');
  if (!window[FRAME_HOOKS]) window[FRAME_HOOKS] = [];

  // ---- Match / lobby: the game hides #mainMenu while you are playing ----
  let inMatch = false, altCap = false;
  const capFor = () => (altCap ? Number(cfg.altCap) || 60 : inMatch ? Number(cfg.fpsCap) || 0 : Number(cfg.lobbyCap) || 0);
  let cap = cfg.activeCap != null ? Number(cfg.activeCap) || 0 : capFor();
  setInterval(() => {
    const menu = document.getElementById('mainMenu');
    if (!menu) return;
    const now = getComputedStyle(menu).display === 'none';
    if (now !== inMatch) {
      inMatch = now;
      window.postMessage({ __mmc: 'match', inMatch }, '*');
      if (!cfg.appPicksCap) { cap = capFor(); lastFrame = 0; lastTick = 0; }
    }
  }, 250);

  const nativeRAF = window.requestAnimationFrame.bind(window);
  let lastFrame = 0, lastMs = 0, frames = 0, lastReport = performance.now(), fpsNow = 0;
  function count(now) {
    frames++;
    if (now - lastReport >= 1000) {
      fpsNow = (frames * 1000) / (now - lastReport);
      window.postMessage({ __mmc: 'fps', fps: fpsNow }, '*');
      frames = 0; lastReport = now;
    }
  }

  // A skipped frame draws nothing, and Chromium then idles its frame clock
  // back to ~60 FPS. Changing one nearly invisible pixel keeps it going.
  let poke = null, pokeOn = false;
  function keepClockRunning() {
    if (!poke) {
      if (!document.body) return;
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      c.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;z-index:2147483647';
      document.body.appendChild(c);
      poke = c.getContext('2d');
    }
    pokeOn = !pokeOn;
    poke.clearRect(0, 0, 1, 1);
    poke.fillStyle = pokeOn ? 'rgba(0,0,0,0.01)' : 'rgba(0,0,0,0.02)';
    poke.fillRect(0, 0, 1, 1);
  }

  // ---- "Page was busy" signal (so a script hitch is not taken for the GPU limit) ----
  // Uses the optimizer's if it is loaded, otherwise its own two cheap monitors.
  let ownBusyAt = -1e9;
  const busyAt = () => (window[OPT] && window[OPT].busyAt ? Math.max(ownBusyAt, window[OPT].busyAt()) : ownBusyAt);
  {
    const mc = new MessageChannel();
    let sentAt = 0;
    mc.port1.onmessage = () => { const w = performance.now() - sentAt; if (w >= 30) ownBusyAt = Math.max(ownBusyAt, performance.now() - w); };
    setInterval(() => { sentAt = performance.now(); mc.port2.postMessage(0); }, 50);
    try {
      new PerformanceObserver((l) => { for (const e of l.getEntries()) ownBusyAt = Math.max(ownBusyAt, e.startTime + e.duration); })
        .observe({ type: 'longtask', buffered: false });
    } catch (e) { /* not available */ }
  }
  // Mouse-move bursts (held click + fast drag) can make one frame late without
  // the GPU being at its limit. One passive counter, nothing else.
  let moves = 0;
  window.addEventListener('mousemove', () => { moves++; }, { capture: true, passive: true });

  // ---- "Unlimited" that never outruns the graphics card ----
  const AUTO_MAX = Number(cfg.autoMax) || 2000;
  const REFRESH = Number(cfg.refreshHz) || 60;
  const AUTO_MIN = Math.max(120, REFRESH);
  // No Limit range: 200 .. 600-700 FPS (top scaled by the screen: 60 Hz -> 600,
  // 165 Hz and faster -> 700), lower if the platform's top is lower.
  const UNL_MAX = Math.min(AUTO_MAX,
    Math.round((600 + Math.min(100, Math.max(0, REFRESH - 60) * 100 / 105)) / 10) * 10);
  const UNL_MIN = Math.min(200, UNL_MAX);
  const unlClamp = (v) => Math.min(UNL_MAX, Math.max(UNL_MIN, Math.round(v)));
  const START_FPS = unlClamp(2 * REFRESH);
  const budget = () => Math.min(0.95, Math.max(0.5, (Number(cfg.gpuBudget) || 85) / 100));
  const STALL_MS = 40;
  const PROBE_EVERY = 10 * 60000, PROBE_DELAY = 1000, PROBE_MAX_MS = 25000;
  let autoFps = START_FPS, lastTick = 0, calmSince = performance.now(), lastStall = 0;
  let ceiling = AUTO_MAX, ceilingCalmSince = performance.now(), recentFrames = [];

  const TAG = String(cfg.pacerTag || '');
  const LEARN_KEY = 'mmc_gpu1';
  let learned = null;   // { limit, matchLimit?, probedAt?, tag }
  try {
    const s = JSON.parse(localStorage.getItem(LEARN_KEY) || 'null');
    if (s && s.tag === TAG && s.limit >= AUTO_MIN) {
      if (s.limit > UNL_MAX) s.limit = UNL_MAX;
      if (s.matchLimit > UNL_MAX) s.matchLimit = UNL_MAX;
      learned = s;
    }
  } catch (e) { learned = null; }
  const safeCeiling = () => {
    if (!learned) return START_FPS;
    if (learned.limit >= UNL_MAX && !learned.matchLimit) return UNL_MAX;
    return unlClamp(learned.limit * budget());
  };
  function saveLearned() { try { localStorage.setItem(LEARN_KEY, JSON.stringify(learned)); } catch (e) { /* ignore */ } }

  let pacerMode = '';
  function resetPacer(mode) {
    pacerMode = mode;
    pendingStall = null; calmSince = ceilingCalmSince = performance.now();
    if (mode === 'auto') { ceiling = safeCeiling(); autoFps = Math.min(START_FPS, ceiling); }
    else { ceiling = AUTO_MAX; autoFps = Math.min(AUTO_MAX, Math.max(AUTO_MIN, cap)); }
  }

  // ---- Lobby test of the GPU limit ----
  let probing = false, probeStart = 0, probeBest = 0, probeSlow = 0, lobbySince = 0, probeRetryAt = 0;
  const probeAllowed = () => !inMatch && !altCap && !(Number(cfg.fpsCap) > 0) && !document.hidden;
  const probeDue = () => performance.now() >= probeRetryAt &&
    (!learned || !learned.probedAt || Date.now() - learned.probedAt >= PROBE_EVERY);
  function lobbyProbe(t) {
    if (!probeAllowed()) { lobbySince = 0; if (probing) endProbe(probeBest, true); return; }
    if (probing) return;
    if (!lobbySince) { lobbySince = t; return; }
    if (t - lobbySince < PROBE_DELAY || !probeDue()) return;
    probing = true; pacerMode = 'probe';
    probeStart = t; probeBest = 0; probeSlow = 0;
    pendingStall = null; lastTick = 0; lastStall = 0; recentFrames = [];
    autoFps = learned ? Math.max(START_FPS, safeCeiling()) : START_FPS;
    ceiling = UNL_MAX; calmSince = t;
  }
  // partial: cut short (Play pressed); what it reached is kept as a lower bound.
  function endProbe(rate, partial) {
    probing = false; pacerMode = ''; pendingStall = null; lastTick = 0;
    if (partial && learned && rate <= learned.limit) rate = 0;
    if (!(rate >= AUTO_MIN)) { probeRetryAt = performance.now() + 60000; return; }
    let limit = Math.min(UNL_MAX, Math.round(rate));
    let matchLimit = learned && learned.matchLimit;
    // A match already showed a lower limit: raise it by at most 5% per test.
    if (matchLimit) { limit = Math.min(limit, Math.round(matchLimit * 1.05)); matchLimit = limit; }
    learned = { limit, matchLimit: matchLimit || undefined, probedAt: partial ? (learned && learned.probedAt) : Date.now(), tag: TAG };
    if (partial) probeRetryAt = 0;
    saveLearned();
  }
  function onGpuStall(rate, t) {
    if (probing) { endProbe(rate); return; }
    if (pacerMode === 'auto') {
      const limit = Math.min(UNL_MAX, Math.max(AUTO_MIN, Math.round(rate)));
      learned = { limit: learned ? Math.min(learned.limit, limit) : limit, matchLimit: limit,
        probedAt: learned && learned.probedAt, tag: TAG };
      saveLearned();
      ceiling = safeCeiling(); autoFps = Math.min(autoFps, ceiling);
    } else {
      autoFps = Math.max(AUTO_MIN, Math.round(rate * 0.75));
      ceiling = Math.max(AUTO_MIN, Math.round(rate * 0.85));
      ceilingCalmSince = t;
    }
    calmSince = t;
  }

  let autoSince = 0, pendingStall = null;
  let lastInputBurst = 0, inputWindowStart = 0, inputWindowMoves = 0;
  function checkInputBurst(now) {
    if (now - inputWindowStart < 100) return;
    if (moves - inputWindowMoves > 30) lastInputBurst = now;   // > ~300 moves a second
    inputWindowStart = now; inputWindowMoves = moves;
  }
  function watchForStalls(t) {
    if (!lastTick) autoSince = t;
    const gap = lastTick ? t - lastTick : 0;
    lastTick = t;
    if (document.hidden) { calmSince = t; return; }
    // The first moments after a switch include a one-off hitch (screen swap).
    if (t - autoSince < (probing ? 300 : 1500)) { calmSince = t; return; }
    checkInputBurst(performance.now());
    const inputBusy = performance.now() - lastInputBurst < 250;
    // A late frame is only the GPU's limit if the page itself was free; it is
    // judged 300 ms later, once the long-task / task-delay reports are in.
    if (pendingStall && performance.now() - pendingStall.at >= 300) {
      const p = pendingStall; pendingStall = null;
      if (!(busyAt() >= p.from - 5)) { onGpuStall(p.rate, t); return; }
    }
    if (gap > STALL_MS && t - lastStall > 2000 && !inputBusy) {
      lastStall = t;
      const before = t - gap;
      const achieved = recentFrames.filter((f) => f > before - 1000).length || autoFps;
      pendingStall = { at: performance.now(), from: before, rate: Math.min(autoFps, achieved) };
      calmSince = t;
      return;
    }
    if (pendingStall) return;
    const step = probing ? 250 : pacerMode === 'auto' ? 1000 : 2000;
    if (t - calmSince < step) return;
    calmSince = t;
    const reachedRate = recentFrames.filter((f) => f > t - step).length * 1000 / step;
    if (probing) {
      probeBest = Math.max(probeBest, reachedRate);
      // Frames land ~10% under the pace even when the GPU keeps up, so 80% counts.
      if (reachedRate >= autoFps * 0.8) {
        probeSlow = 0;
        if (autoFps >= UNL_MAX) { endProbe(UNL_MAX); return; }
        autoFps = Math.min(UNL_MAX, Math.round(autoFps * 1.5));
      } else if (++probeSlow >= 3) { endProbe(probeBest); return; }
      if (t - probeStart > PROBE_MAX_MS) endProbe(probeBest);
      return;
    }
    if (pacerMode === 'auto') {
      ceiling = safeCeiling(); if (autoFps > ceiling) autoFps = ceiling;
      if (autoFps < ceiling && reachedRate >= autoFps * 0.8) autoFps = Math.min(ceiling, Math.round(autoFps * 1.1));
      return;
    }
    // Stall Guard (fixed caps above 120): creep up 3% every 2 s while the
    // rate is reached; every 2 minutes without a freeze allow 2% more.
    if (reachedRate >= autoFps * 0.95) autoFps = Math.min(ceiling, Math.round(autoFps * 1.03));
    if (t - ceilingCalmSince >= 120000) { ceiling = Math.min(AUTO_MAX, Math.round(ceiling * 1.02)); ceilingCalmSince = t; }
  }

  // Sleep on a timer only when the next frame is far away (caps of ~60 and
  // lower). Sleeping before faster frames lets the frame clock fall to 60 FPS.
  const SLEEP_OVER_MS = 10, WAKE_MS = 6;
  const guarded = () => cap > AUTO_MIN;
  let paceNow = 0;
  function schedule(callback) {
    const tick = (t) => {
      lobbyProbe(t);
      const auto = probing || !(cap > 0);
      const paced = auto || guarded();
      const mode = probing ? 'probe' : auto ? 'auto' : paced ? 'guard' + cap : '';
      if (paced && !probing && mode !== pacerMode) resetPacer(mode);
      if (paced) watchForStalls(t); else lastTick = 0;
      paceNow = auto ? autoFps : paced ? Math.min(cap, autoFps) : cap;
      const interval = 1000 / paceNow;
      const wait = lastFrame + interval - t;
      if (wait <= 0.2 && Date.now() !== lastMs) {
        lastMs = Date.now();
        if (paced) {
          recentFrames.push(t);
          if (recentFrames.length > 4000 || t - recentFrames[0] > 1500) recentFrames = recentFrames.filter((f) => t - f <= 1500);
        }
        lastFrame = wait < -interval ? t : lastFrame + interval;
        count(t);
        callback(t);
        // Overlays / the optimizer: once per drawn game frame, never per engine tick.
        for (const h of window[FRAME_HOOKS]) { try { h(t); } catch (e) { /* never break the game loop */ } }
      } else if (!auto && wait > SLEEP_OVER_MS) {
        setTimeout(() => { keepClockRunning(); nativeRAF(tick); }, wait - WAKE_MS);
      } else {
        keepClockRunning();
        const opt = window[OPT];
        // The optimizer may hand this empty engine frame's turn to waiting
        // tasks (network, timers) first; otherwise ask for the next frame.
        if (!(opt && opt.nextFrame && opt.nextFrame(tick, wait, { pace: paceNow, fps: fpsNow, refresh: REFRESH }))) nativeRAF(tick);
      }
    };
    return nativeRAF(tick);
  }

  Object.defineProperty(window, 'requestAnimFrame', { configurable: true, get: () => schedule, set: () => {} });

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    if (e.data.__mmc === 'cap') {
      cap = Number(e.data.cap) || 0;
      if ('match' in e.data) inMatch = !!e.data.match;
      if ('alt' in e.data) altCap = !!e.data.alt;
      lastFrame = 0; lastTick = 0;
    } else if (e.data.__mmc === 'cfg' && !cfg.appPicksCap && /^(fpsCap|lobbyCap|altCap)$/.test(e.data.key)) {
      cap = capFor(); lastFrame = 0; lastTick = 0;
    }
  });
};
