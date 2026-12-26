// QR launcher: makes sure the bridge is running, then prints a terminal QR that pairs the Even app automatically.
//   npm run qr        (on Windows: scripts\windows\qr.bat)
//
// The QR encodes  http://<tailscale-ip>:<port>/#pair=<eho2 pairing code>  (the same code `npm run pair` prints).
// Scan it in the Even app -> Even Hub Prototype Mode: the app opens the bridge page, reads #pair=, saves it and removes it from
// the address bar. A URL fragment is never sent to the server, so the token does not reach the bridge or its logs.
// The URL / pairing code / token are NEVER printed: the evenhub output is captured and every line containing them is dropped.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as secrets from '../bridge/secrets.mjs';
import { connectionInfo } from '../bridge/tailscale.mjs';
import { ensureDesktopLauncher } from './desktop-launcher.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const evenhub = join(root, 'app', 'node_modules', '@evenrealities', 'evenhub-cli', 'main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const healthy = async () => {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
};

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

// 1. Bridge: leave a healthy one alone; otherwise start it with the daemon and wait (bounded) until /healthz answers
let started = false;
if (!(await healthy())) {
  console.log('Bridge is not running - starting it...');
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'daemon.mjs'), 'start'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.error) fail(`Could not start the bridge: ${r.error.message}`);
  started = true;
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) {
    await sleep(500);
    ok = await healthy();
  }
  if (!ok) fail('The bridge did not become healthy within 20 s. Check run/bridge.log (npm run bg:status).');
}

// 2. Connection info (same logic as scripts/pair.mjs). The QR uses the direct Tailscale IP over HTTP as its base.
const info = connectionInfo(PORT);
if (!info.ip) fail('No Tailscale address found. Start Tailscale and sign in, or set EHO_TAILSCALE_IP=100.x.y.z.');
const token = secrets.token();
const code = 'eho2.' + Buffer.from(JSON.stringify({ b: info.bases, k: token })).toString('base64url');
const url = `http://${info.ip}:${PORT}/#pair=${code}`;

// 3. evenhub qr (terminal QR, no -e). Spawn node on the CLI directly with an argument array so cmd.exe cannot mangle the '#'.
if (!existsSync(evenhub)) fail('evenhub CLI not found. Run "npm install" in the app/ folder first.');
const r = spawnSync(process.execPath, [evenhub, 'qr', '-u', url], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
if (r.error || r.status !== 0) fail(`evenhub qr failed${r.error ? `: ${r.error.message}` : ` (exit ${r.status})`}.`);

// 4. Keep only the QR art: drop every line holding the URL, the pairing code, the token or any "pair=" value
const secretish = [url, code, token, 'pair=', 'eho2.'];
let art = `${r.stdout}\n${r.stderr}`
  .split(/\r?\n/)
  .filter((l) => !secretish.some((s) => l.includes(s)));
while (art.length && !art[0].trim()) art.shift();
while (art.length && !art[art.length - 1].trim()) art.pop();
if (art.length < 10) fail('evenhub did not print a QR code.');

// Like evenhub does on a terminal: force white-on-black so the QR scans on light and dark themes alike
if (process.stdout.isTTY) art = art.map((l, i) => (i === 0 && /^\u2584+$/.test(l) ? `\x1b[38;2;255;255;255m${l}\x1b[0m` : `\x1b[48;2;0;0;0m\x1b[38;2;255;255;255m${l}\x1b[0m`));

console.log(`\n${art.join('\n')}\n`);
console.log('Scan this QR code in the Even app -> Even Hub Prototype Mode (bridge URL and token sync automatically).');
console.log(`Bridge: ${started ? 'started' : 'running'} on port ${PORT}.`);

// 5. One-time convenience: a double-clickable launcher on the Desktop (never overwrites an existing file)
try {
  const launcher = await ensureDesktopLauncher();
  if (launcher.created) console.log(`Created a desktop launcher: ${launcher.path} (double-click it next time to show this QR).`);
} catch {
  // never let the launcher affect the QR run
}
