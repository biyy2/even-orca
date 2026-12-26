// Checks that everything needed is present (installs nothing). Works on Windows, macOS and Linux.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { which, findOrca } from '../bridge/platform.mjs';
import { whisperBin, modelPath } from '../bridge/whisper.mjs';
import { tailscaleBin, tailscaleIPv4, magicDnsName, serveUrlFor } from '../bridge/tailscale.mjs';
import { tokenFile } from '../bridge/secrets.mjs';

let bad = 0;
const row = (ok, name, msg = '', required = true) => {
  console.log(`${ok ? 'OK  ' : required ? 'NG  ' : 'WARN'} ${name}${msg && !ok ? ' — ' + msg : ''}`);
  if (!ok && required) bad++;
};

const major = Number(process.versions.node.split('.')[0]);
row(major >= 20, `node ${process.versions.node}`, 'Node.js 20 or newer is required');

const orca = findOrca();
const orcaOk = which(orca) !== null;
row(orcaOk, `orca (${orca})`, 'Install Orca and enable its CLI (https://github.com/stablyai/orca), or set ORCA_BIN to its location');
if (orcaOk) {
  try {
    execFileSync(orca, ['status', '--json'], { stdio: 'ignore', timeout: 15000, windowsHide: true });
    row(true, 'orca runtime');
  } catch {
    row(false, 'orca runtime', 'Start the Orca app');
  }
}

row(!!tailscaleBin(), 'tailscale CLI', 'Install Tailscale');
const ip = tailscaleIPv4();
row(!!ip, `tailscale IPv4 ${ip ?? ''}`, 'Sign in to Tailscale (or set EHO_TAILSCALE_IP)');
const dns = magicDnsName();
row(!!dns, `MagicDNS ${dns ?? ''}`, 'Works without MagicDNS; the app can connect by IP', false);
const serve = serveUrlFor(Number(process.env.PORT || 8787));
row(!!serve, `tailscale serve → bridge ${serve ?? ''}`, 'Optional (plain HTTP over the Tailscale IP works). For HTTPS see the hint printed by npm run pair', false);

row(existsSync(new URL('../app/dist/index.html', import.meta.url)), 'app/dist', 'Run npm run build:app (only needed to open the app in a browser via the bridge)', false);
row(existsSync(tokenFile), 'bridge/.token', 'Created automatically on first start or by npm run pair', false);

// Voice is optional
row(!!whisperBin(), 'whisper-cli (voice, optional)', 'Optional: only voice replies are disabled without it. Install whisper.cpp and put it on PATH or set WHISPER_BIN', false);
row(existsSync(modelPath()), 'whisper model (voice, optional)', 'Optional: npm run get-model (about 550 MB download)', false);

console.log(bad ? `\n${bad} required check(s) failed.` : '\nAll required checks passed.');
process.exit(bad ? 1 : 0);
