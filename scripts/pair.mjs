// Prints the Tailscale connection info: bridge URLs, token, and the pairing code (eho2.…) to paste into the app.
// The token lives in bridge/.token (generated on first use, git-ignored). Usage: npm run pair [-- --copy] [-- --json]
import { execFileSync } from 'node:child_process';
import * as secrets from '../bridge/secrets.mjs';
import { connectionInfo } from '../bridge/tailscale.mjs';
import { isWin } from '../bridge/platform.mjs';

const PORT = Number(process.env.PORT || 8787);
const info = connectionInfo(PORT);
const token = secrets.token();

if (!info.bases.length) {
  console.error('No Tailscale address found. Start Tailscale and sign in, or set EHO_TAILSCALE_IP=100.x.y.z.');
  process.exit(1);
}

// Pairing code: eho2.<base64url(JSON {b: [bridge URLs...], k: token})>, in priority order (HTTPS serve URL, then Tailscale IP over HTTP)
const code = 'eho2.' + Buffer.from(JSON.stringify({ b: info.bases, k: token })).toString('base64url');

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ bases: info.bases, token, code }, null, 2));
  process.exit(0);
}

console.log('Even Orca - Tailscale connection info\n');
console.log('Bridge addresses (in priority order):');
info.bases.forEach((b, i) => console.log(`  ${i + 1}. ${b}`));
console.log(`\nToken        : ${token}`);
console.log(`Pairing code : ${code}`);
console.log('\nIn the app settings, paste the pairing code, or enter the bridge URL and token separately.');
console.log(`Browser check: ${info.bases[info.bases.length - 1]}/  (only from devices on your tailnet)`);

if (!info.https && info.suggestedServe) {
  console.log('\n[optional] To also use HTTPS (MagicDNS), run this command yourself (it is not run for you and existing serve settings are not changed):');
  console.log(`  tailscale serve --bg --https=${info.suggestedServe.port} http://127.0.0.1:${PORT}`);
  console.log(`  -> adds ${info.suggestedServe.url}. Run npm run pair again afterwards to include it in the pairing code.`);
  console.log(`  (npm run build:app also adds ${info.suggestedServe.url} to the app's network allow-list)`);
}

if (process.argv.includes('--copy')) {
  try {
    execFileSync(isWin ? 'clip' : process.platform === 'darwin' ? 'pbcopy' : 'xclip', isWin || process.platform === 'darwin' ? [] : ['-selection', 'clipboard'], { input: code, windowsHide: true });
    console.log('\nPairing code copied to the clipboard.');
  } catch {
    console.log('\n(Could not copy to the clipboard. Copy the pairing code above manually.)');
  }
}
