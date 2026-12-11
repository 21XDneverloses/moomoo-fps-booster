# MooMoo FPS Booster + Gameplay Optimizer

The two performance parts of MooMoo Client (taken from 1.0.31), on their own, with nothing else from the client.

- **FPS Booster** lifts the browser's 60 Hz limit and paces the game's frames so the screen doesn't freeze at high FPS.
- **Gameplay Optimizer** keeps network messages and input from waiting behind those extra frames, which is what caused the freezes and ping jumps while holding click and dragging.

## Run it

```
npm install
npm start
```

This opens moomoo.io in a small Electron app that has only these two modules. The **FPS** menu sets the match cap, lobby cap, F8 cap and GPU Budget. The **Optimizer** menu turns the optimizer, Lighter UI, ad hiding and render resolution on or off. Settings are saved to `config.json` in the app's data folder.

## Files

| File | Where it runs | What it is |
|---|---|---|
| `src/fps-booster/engine-switches.js` | main process | Chromium switches that remove the frame limit (restart to change) |
| `src/fps-booster/pacer.js` | game page | Frame pacer: caps, No Limit auto-tuning, stall guard, match/lobby detection |
| `src/gameplay-optimizer/optimizer.js` | game page | Task yield, held-mouse batching, strict auto levels, Lighter UI, ad hiding, render resolution |
| `src/main.js`, `src/preload.js` | Electron | Minimal launcher that wires the two together |
| `test/smoke.js`, `test/input.js`, `test/mock/` | dev | Cap and input-flood tests against a mock game loop (`xvfb-run -a node test/smoke.js` on Linux) |

## What each module needs

**FPS Booster**
- Must run in Electron (or another Chromium shell where you can set command-line switches). A normal browser userscript can't set `disable-frame-rate-limit` / `disable-gpu-vsync`, so without them the pacer can only cap, not unlock.
- `pacer.js` goes in with `contextBridge.executeInMainWorld` from a preload script, before the game's scripts run.
- Gets from the app (all optional): `refreshHz` and `autoMax` (from `engine-switches.js`), `pacerTag`, and the caps. With `appPicksCap: true` the app picks the cap and sends `{ __mmc: 'cap', cap, match, alt }`; without it the page picks the cap from `fpsCap` / `lobbyCap` itself.
- Stores the learned GPU limit in `localStorage` `mmc_gpu1`.
- Does not need the optimizer. If the optimizer is loaded, the pacer uses it.

**Gameplay Optimizer**
- Task yield only works together with the FPS Booster: it runs inside the pacer's empty engine frames. Without the booster there are no empty frames to yield from, so that part does nothing.
- Held-mouse batching uses the pacer's once-per-frame hook. Without the pacer it falls back to passing at most one held move every 4 ms.
- Lighter UI, ad hiding and render resolution work on their own.

## What was left out

Everything else in MooMoo Client: launcher, auto-update, mod menu, HUD, visuals, shop, game-data reader, Discord status, Stats box, diagnostics log, network readout, the Ghostery ad blocker (only the CSS ad hiding is here), and the opt-in game-script patches "Skip Redraws When Idle" and "Smooth Over Server Pauses" (those rewrite the game's code, which the game can detect).

## Rules kept from the client

- Nothing here sends anything to the game server or touches its WebSocket.
- Nothing draws its own uncapped loop; per-frame work runs once per drawn game frame.
- Two page changes the game could notice if it ever checks for them, same as in the full client: the `requestAnimFrame` getter (the pacer itself) and, only when render resolution is under 100%, the `devicePixelRatio` getter. The optimizer also drops some held-button mouse moves before the game sees them.
