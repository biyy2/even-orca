// 接続トークン。初回起動時に乱数で生成し bridge/.token(git 管理外)に保存する。
// ソースにも設定ファイルにも直書きしない。環境変数 EHO_TOKEN があればそれを優先する。
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { dirOf } from './platform.mjs';

const dir = dirOf(import.meta.url);

// Windows は mode が効かないので、icacls で自分のアカウントだけに絞る(失敗してもトークン自体は有効)
function restrict(file) {
  if (process.platform !== 'win32' || !process.env.USERNAME) return;
  try {
    execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`], { stdio: 'ignore', windowsHide: true });
  } catch {
    // ignore
  }
}

function secret(name, make) {
  const file = join(dir, name);
  try {
    // 'wx' は既にあれば失敗する。同時起動でも片方の値だけが残る(mode は POSIX のみ有効)
    writeFileSync(file, make(), { mode: 0o600, flag: 'wx' });
    restrict(file);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  return readFileSync(file, 'utf8').trim();
}

export const tokenFile = join(dir, '.token');
export const token = () => process.env.EHO_TOKEN || secret('.token', () => randomBytes(24).toString('base64url'));
