// Runs the bridge in the background (hidden window on Windows).
//   node scripts/daemon.mjs start|stop|restart|status
// The PID is in run/bridge.pid and the log in run/bridge.log (both git-ignored).
import { spawn, execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const runDir = join(root, 'run');
const pidFile = join(runDir, 'bridge.pid');
export const logFile = join(runDir, 'bridge.log');
const PORT = Number(process.env.PORT || 8787);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readPid = () => {
  try {
    return Number(readFileSync(pidFile, 'utf8').trim()) || null;
  } catch {
    return null;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function healthy() {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}

async function start() {
  const old = readPid();
  if (old && alive(old)) {
    console.log(`already running: pid=${old} log=${logFile}`);
    return 0;
  }
  mkdirSync(runDir, { recursive: true });
  const out = openSync(logFile, 'a');
  const child = spawn(process.execPath, ['bridge/server.mjs'], {
    cwd: root,
    env: process.env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  closeSync(out);
  writeFileSync(pidFile, String(child.pid));
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    if (!alive(child.pid)) break;
    if (await healthy()) {
      console.log(`started: pid=${child.pid} log=${logFile}`);
      return 0;
    }
  }
  console.error(`failed to start (see ${logFile})`);
  rmSync(pidFile, { force: true });
  return 1;
}

function stop() {
  const pid = readPid();
  if (!pid || !alive(pid)) {
    console.log('not running');
    rmSync(pidFile, { force: true });
    return 0;
  }
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid);
  } catch (e) {
    console.error(`stop failed: ${e.message}`);
    return 1;
  }
  rmSync(pidFile, { force: true });
  console.log(`stopped pid=${pid}`);
  return 0;
}

async function status() {
  const pid = readPid();
  const up = pid && alive(pid);
  console.log(`pid: ${pid ?? '-'} (${up ? 'running' : 'not running'})`);
  console.log(`log: ${existsSync(logFile) ? logFile : '-'}`);
  console.log(`healthz (127.0.0.1:${PORT}): ${(await healthy()) ? 'ok' : 'down'}`);
  return up ? 0 : 1;
}

const cmd = process.argv[2] || 'status';
const code = cmd === 'start' ? await start() : cmd === 'stop' ? stop() : cmd === 'restart' ? (stop(), await sleep(500), await start()) : await status();
process.exit(code);
