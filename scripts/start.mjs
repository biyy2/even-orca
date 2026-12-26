// Runs the bridge (bridge/server.mjs) in the foreground. It listens only on the Tailscale IPv4 and loopback.
// No tunnel (cloudflared) or ntfy.sh is used. Stop it with Ctrl+C.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const p = spawn(process.execPath, ['bridge/server.mjs'], { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true });
p.on('exit', (code) => process.exit(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => p.kill());
