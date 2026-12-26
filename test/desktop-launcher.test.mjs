// Desktop launcher: creates EvenOrca-QR.bat / .command in a Desktop folder. Uses temp dirs only, never the real Desktop. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDesktopLauncher } from '../scripts/desktop-launcher.mjs';

const tempDirs = [];
const tempDir = (prefix) => {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
};
test.after(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

const FAKE_ROOT = 'C:\\Users\\Someone\\orca-glass';

test('win32: creates EvenOrca-QR.bat with cd /d and npm run qr', async () => {
  const desktop = tempDir('orca-desk-win-');
  const r = await ensureDesktopLauncher({ platform: 'win32', root: FAKE_ROOT, desktopDir: desktop });
  const file = path.join(desktop, 'EvenOrca-QR.bat');
  assert.equal(r.created, true);
  assert.equal(r.path, file);
  const text = readFileSync(file, 'utf8');
  assert.ok(text.includes(`cd /d "${FAKE_ROOT}"`), text);
  assert.ok(text.includes('call npm run qr'), text);
  assert.ok(text.includes('\r\n'), 'CRLF line endings');
  assert.ok(!text.replace(/\r\n/g, '').includes('\n'), 'no bare LF');
});

test('darwin: creates EvenOrca-QR.command with shebang, cd and npm run qr', async () => {
  const desktop = tempDir('orca-desk-mac-');
  const root = '/Users/me/my "odd" $dir`x`/orca-glass';
  const r = await ensureDesktopLauncher({ platform: 'darwin', root, desktopDir: desktop });
  const file = path.join(desktop, 'EvenOrca-QR.command');
  assert.equal(r.created, true);
  assert.equal(r.path, file);
  const text = readFileSync(file, 'utf8');
  assert.ok(text.startsWith('#!/bin/sh\n'), text);
  assert.ok(text.includes('cd "/Users/me/my \\"odd\\" \\$dir\\`x\\`/orca-glass" || exit 1'), text);
  assert.ok(text.includes('npm run qr'), text);
  if (process.platform !== 'win32') {
    assert.ok((statSync(file).mode & 0o111) !== 0, 'executable bit set');
  }
});

test('existing target is never overwritten', async () => {
  const desktop = tempDir('orca-desk-exists-');
  const file = path.join(desktop, 'EvenOrca-QR.bat');
  const custom = Buffer.from('@echo my own launcher\r\n\x00\xff bytes', 'latin1');
  writeFileSync(file, custom);
  const r = await ensureDesktopLauncher({ platform: 'win32', root: FAKE_ROOT, desktopDir: desktop });
  assert.equal(r.created, false);
  assert.equal(r.reason, 'exists');
  assert.ok(readFileSync(file).equals(custom), 'content unchanged byte-for-byte');
});

test('unsupported platform creates nothing; missing desktop dir does not throw', async () => {
  const desktop = tempDir('orca-desk-linux-');
  const r = await ensureDesktopLauncher({ platform: 'linux', root: FAKE_ROOT, desktopDir: desktop });
  assert.deepEqual(r, { created: false });
  assert.deepEqual(readdirSafe(desktop), []);

  const missing = path.join(desktop, 'does-not-exist');
  const r2 = await ensureDesktopLauncher({ platform: 'win32', root: FAKE_ROOT, desktopDir: missing });
  assert.equal(r2.created, false);
  assert.equal(r2.reason, 'no-desktop');
  assert.equal(existsSync(missing), false, 'missing desktop folder is not created');

  const r3 = await ensureDesktopLauncher({ platform: 'darwin', root: FAKE_ROOT, desktopDir: missing });
  assert.equal(r3.created, false);
});

test('trailing separator is stripped from the root in the bat cd line', async () => {
  const desktop = tempDir('orca-desk-trail-');
  const r = await ensureDesktopLauncher({ platform: 'win32', root: FAKE_ROOT + '\\', desktopDir: desktop });
  assert.equal(r.created, true);
  assert.ok(readFileSync(r.path, 'utf8').includes(`cd /d "${FAKE_ROOT}"`));
});

test('importing the helper starts nothing', async () => {
  const mod = await import('../scripts/desktop-launcher.mjs');
  assert.equal(typeof mod.ensureDesktopLauncher, 'function');
  assert.deepEqual(Object.keys(mod), ['ensureDesktopLauncher']);
});

function readdirSafe(dir) {
  return existsSync(dir) ? readdirSync(dir) : [];
}
