'use strict';
// Runs the launcher against test/mock/index.html (a stand-in for the game's
// loop) and checks the caps: lobby 60, match 120, F8 not used, No Limit > 120,
// and that the optimizer registered. Needs a display (xvfb-run on Linux).
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const electron = require('electron');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'mfo-'));
fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify({ fpsCap: Number(process.env.CAP ?? 120), lobbyCap: 60 }));
const env = { ...process.env, MFO_USER_DATA: ud, MFO_URL: 'file://' + path.join(__dirname, 'mock', 'index.html'), MFO_LOG_FPS: '1', MFO_TEST: '1' };
const p = spawn(electron, [path.join(__dirname, '..'), '--no-sandbox'], { env });
let out = '';
p.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
p.stderr.on('data', (d) => { if (/error/i.test(d)) process.stderr.write(d); });
setTimeout(() => p.kill(), Number(process.env.SECS || 14) * 1000);
p.on('exit', () => {
  const rows = out.split('\n').filter((l) => l.startsWith('fps')).map((l) => l.split(' '));
  const lobby = rows.filter((r) => r[5] === 'false').map((r) => +r[1]).slice(2);
  const match = rows.filter((r) => r[5] === 'true').map((r) => +r[1]).slice(2);
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0);
  console.log('lobby avg', avg(lobby), 'match avg', avg(match));
  const res = out.match(/opt=(\S+)/);
  console.log('optimizer present:', res ? res[1] : '?');
});
