'use strict';
// Held-mouse flood test: in a "match" at cap 120, holds the left button over
// the mock game's canvas and sends ~2000 moves/s for 4 s. With the optimizer
// on, the game should get about one move per drawn frame once batching is up.
const { spawn } = require('child_process');
const path = require('path'), os = require('os'), fs = require('fs');
const electron = require('electron');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'mfo-'));
fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify({ fpsCap: 120, lobbyCap: 60, optimizer: process.env.OPT !== '0' }));
const env = { ...process.env, MFO_USER_DATA: ud, MFO_URL: 'file://' + path.join(__dirname, 'mock', 'index.html'), MFO_TEST: '1', MFO_INPUT_TEST: '1' };
const p = spawn(electron, [path.join(__dirname, '..'), '--no-sandbox'], { env });
p.stdout.on('data', (d) => { const s = String(d); if (/^input|^levels/m.test(s)) process.stdout.write(s); });
setTimeout(() => p.kill(), 16000);
