// Builds the personal Even Hub package (.ehpk).
//   npm run build:app            → app/even-orca.ehpk
// Steps: tsc -> vite build -> generate app.personal.json (network allow-list filled with the Tailscale addresses detected at run time) -> evenhub pack.
// Machine-specific addresses go only into app/app.personal.json (git-ignored). The token is never included in the package.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectionInfo } from '../bridge/tailscale.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = join(root, 'app');
const PORT = Number(process.env.PORT || 8787);
const bin = (...p) => join(app, 'node_modules', ...p);

function node(script, args, label) {
  console.log(`> ${label}`);
  const r = spawnSync(process.execPath, [script, ...args], { cwd: app, stdio: 'inherit', windowsHide: true });
  if (r.status !== 0) {
    console.error(`${label} failed (exit ${r.status})`);
    process.exit(r.status || 1);
  }
}

if (!existsSync(bin('typescript', 'bin', 'tsc'))) {
  console.error('app/node_modules is missing. Run first: npm install --prefix app');
  process.exit(1);
}

node(bin('typescript', 'bin', 'tsc'), [], 'tsc');
node(bin('vite', 'bin', 'vite.js'), ['build'], 'vite build');

const info = connectionInfo(PORT);
const origins = new Set(info.bases);
if (info.suggestedServe) origins.add(info.suggestedServe.url); // so the app also reaches the bridge if `tailscale serve --https=8443` is added later
if (info.dns) origins.add(`https://${info.dns}`);
for (const o of (process.env.EHO_EXTRA_WHITELIST || '').split(',').map((s) => s.trim()).filter(Boolean)) origins.add(o);
if (!info.bases.length) console.warn('WARNING: no Tailscale address was found, so the package would have an empty network allow-list. Set EHO_TAILSCALE_IP and run again.');

const meta = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8'));
// Personal build: uses a different package_id / name than the public one (overridable by env vars; lowercase alphanumerics and dots only)
meta.package_id = process.env.EHO_PACKAGE_ID || 'com.biyy2.evenorca';
meta.name = process.env.EHO_APP_NAME || 'Even Orca';
const net = meta.permissions.find((p) => p.name === 'network');
net.whitelist = [...origins];
const metaFile = join(app, 'app.personal.json');
writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');
console.log(`package_id=${meta.package_id} name="${meta.name}" version=${meta.version}`);
console.log(`network whitelist: ${net.whitelist.join(', ') || '(empty)'}`);

const out = join(app, 'even-orca.ehpk');
node(bin('@evenrealities', 'evenhub-cli', 'main.js'), ['pack', metaFile, join(app, 'dist'), '-o', out], 'evenhub pack');
console.log(`\nbuilt: ${out}`);
