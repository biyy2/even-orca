// Desktop launcher: creates a double-clickable "show the pairing QR" file on the user's Desktop the first time `npm run qr` runs.
//   Windows: EvenOrca-QR.bat      macOS: EvenOrca-QR.command
// Never overwrites an existing file and never throws. Importing this module starts nothing.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '');
const WIN_NAME = 'EvenOrca-QR.bat';
const MAC_NAME = 'EvenOrca-QR.command';

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// Windows Desktop can be redirected (OneDrive, etc.), so ask the shell; fall back to ~/Desktop.
function windowsDesktop() {
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
    const p = (r.stdout || '').trim();
    if (!r.error && r.status === 0 && p && isDir(p)) return p;
  } catch {
    // fall through to the default
  }
  return path.join(os.homedir(), 'Desktop');
}

// Inside a double-quoted POSIX shell string: escape \ " $ and `
const shellEscape = (s) => s.replace(/[\\"$`]/g, (c) => '\\' + c);

function batContent(root) {
  // "%" is special in .bat files; double it so it survives expansion
  const dir = root.replace(/%/g, '%%');
  return ['@echo off', `cd /d "${dir}"`, 'call npm run qr', 'echo.', 'pause', ''].join('\r\n');
}

function commandContent(root) {
  return ['#!/bin/sh', `cd "${shellEscape(root)}" || exit 1`, 'npm run qr', 'printf "\\nPress Enter to close..."', 'read _', ''].join('\n');
}

export async function ensureDesktopLauncher(options = {}) {
  try {
    const platform = options.platform ?? process.platform;
    const root = (options.root ?? defaultRoot).replace(/[\\/]+$/, '');

    let desktop;
    let name;
    let content;
    if (platform === 'win32') {
      name = WIN_NAME;
      desktop = options.desktopDir ?? (typeof options.resolveDesktop === 'function' ? options.resolveDesktop() : windowsDesktop());
      content = batContent(root);
    } else if (platform === 'darwin') {
      name = MAC_NAME;
      desktop = options.desktopDir ?? (typeof options.resolveDesktop === 'function' ? options.resolveDesktop() : path.join(os.homedir(), 'Desktop'));
      content = commandContent(root);
    } else {
      return { created: false };
    }

    if (!desktop || !isDir(desktop)) return { created: false, reason: 'no-desktop' };

    const file = path.join(desktop, name);
    if (existsSync(file)) return { created: false, path: file, reason: 'exists' };

    try {
      // 'wx' fails if the file appears in the meantime, so a race can never overwrite it
      writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (err && err.code === 'EEXIST') return { created: false, path: file, reason: 'exists' };
      throw err;
    }
    if (platform === 'darwin') chmodSync(file, 0o755);
    return { created: true, path: file };
  } catch (err) {
    return { created: false, error: err?.message ?? String(err) };
  }
}
