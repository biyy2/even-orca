// OS 差の吸収(Windows / macOS / Linux)。シェルを介さずに実行ファイルを探す。
import { statSync } from 'node:fs';
import { delimiter, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

export const isWin = process.platform === 'win32';

// file:// URL を OS のパスにする(Windows の "/C:/..." 問題を避ける)
export const dirOf = (metaUrl) => fileURLToPath(new URL('.', metaUrl));

const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

// Every match for a command on PATH (plus extraDirs), in order. On Windows PATHEXT is honoured.
export function whichAll(cmd, extraDirs = []) {
  if (isAbsolute(cmd)) return isFile(cmd) ? [cmd] : [];
  const dirs = [...(process.env.PATH || process.env.Path || '').split(delimiter).filter(Boolean), ...extraDirs];
  const exts = isWin ? [...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean), ''] : [''];
  const out = [];
  for (const d of dirs) {
    for (const e of exts) {
      const p = join(d, cmd + e);
      if (isFile(p) && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

// First match, or null
export const which = (cmd, extraDirs = []) => whichAll(cmd, extraDirs)[0] ?? null;

export const installed = (cmd) => which(cmd) !== null;

// Well-known per-user install dirs of the coding CLIs that are often missing from PATH (derived from the home dir, never hard-coded to a user)
export function cliDirs() {
  const home = homedir();
  if (isWin) {
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || join(home, 'AppData', 'Roaming');
    return [join(local, 'agy', 'bin'), join(local, 'cursor-agent'), join(roaming, 'npm'), join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.cursor', 'bin'), join(home, '.bun', 'bin')];
  }
  return [join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.cursor', 'bin'), join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), join(home, '.volta', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

// orca CLI の場所: ORCA_BIN > PATH 上の orca > Windows の既定のインストール先
export function findOrca() {
  // 利用者テキストを引数に渡すので shell は使わない。.cmd ラッパーが見つかったら隣の orca.exe を使う
  const exe = (p) => (/\.(cmd|bat)$/i.test(p) && isFile(p.replace(/\.(cmd|bat)$/i, '.exe')) ? p.replace(/\.(cmd|bat)$/i, '.exe') : p);
  if (process.env.ORCA_BIN) return exe(process.env.ORCA_BIN);
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const candidates = isWin
    ? [join(local, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')]
    : ['/Applications/Orca.app/Contents/Resources/bin/orca'];
  // .cmd ラッパーは execFile から直接呼べないので .exe を優先して探す
  const onPath = isWin ? which('orca.exe') : which('orca');
  return (onPath && exe(onPath)) || candidates.find(isFile) || 'orca';
}

