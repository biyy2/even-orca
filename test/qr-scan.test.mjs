// QR pairing scan: extractPairingCode, decoding a rendered QR with jsQR, and the page / manifest / i18n wiring. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import { readFileSync } from 'node:fs';

// app/src/qr-scan.ts imports './pairing' and './i18n' without extensions (the Vite build resolves them). Node's ESM loader needs the .ts added, so
// resolve those the same way test/webview.test.mjs does. Static imports would run before this hook is registered, so they are dynamic below.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND' && /^\\.\\.?\\//.test(spec) && !/\\.\\w+$/.test(spec)) return next(spec + '.ts', ctx);
    throw e;
  }
}`),
);
const { extractPairingCode, decodeImageData, assetToDataUrl } = await import('../app/src/qr-scan.ts');
const { parseCode } = await import('../app/src/pairing.ts');

const TOKEN = 'abcDEF123_-xyzABC789';
const CODE = 'eho2.' + Buffer.from(JSON.stringify({ b: ['http://100.74.1.2:8787'], k: TOKEN })).toString('base64url');
const OTHER_HOST_CODE = 'eho2.' + Buffer.from(JSON.stringify({ b: ['http://8.8.8.8:8787'], k: TOKEN })).toString('base64url');

test('extractPairingCode: #pair=<code> in the hash of the bridge URL', () => {
  assert.equal(extractPairingCode(`http://100.74.1.2:8787/#pair=${CODE}`), CODE);
  assert.equal(extractPairingCode(`https://pc.tailnet-x.ts.net/#pair=${CODE}`), CODE);
});

test('extractPairingCode: ?pair=<code> in the query, with other params, amp;pair and URL-encoded values', () => {
  assert.equal(extractPairingCode(`http://100.74.1.2:8787/?pair=${CODE}`), CODE);
  assert.equal(extractPairingCode(`http://100.74.1.2:8787/?a=1&pair=${CODE}&b=2`), CODE);
  assert.equal(extractPairingCode(`http://100.74.1.2:8787/?a=1&amp;pair=${CODE}`), CODE);
  assert.equal(extractPairingCode(`http://100.74.1.2:8787/?pair=${encodeURIComponent(CODE)}`), CODE);
});

test('extractPairingCode: raw eho2.… codes, with surrounding whitespace trimmed', () => {
  assert.equal(extractPairingCode(CODE), CODE);
  assert.equal(extractPairingCode(`  \n${CODE}\n `), CODE);
});

test('extractPairingCode: rejects random text, non-Tailscale codes, broken codes and empty input', () => {
  assert.equal(extractPairingCode(''), null);
  assert.equal(extractPairingCode('   '), null);
  assert.equal(extractPairingCode('hello world'), null);
  assert.equal(extractPairingCode('https://example.com/'), null);
  assert.equal(extractPairingCode('https://example.com/#pair=demo'), null);
  assert.equal(extractPairingCode('https://example.com/?pair=' + CODE.slice(0, 20)), null);
  assert.equal(extractPairingCode(`https://example.com/#pair=${OTHER_HOST_CODE}`), null, 'a non-Tailscale host is not accepted');
  assert.equal(extractPairingCode(OTHER_HOST_CODE), null);
  assert.equal(extractPairingCode('eho2.%%%%'), null);
  assert.equal(extractPairingCode('eho2.'), null);
  assert.equal(extractPairingCode('demo'), null);
  assert.equal(extractPairingCode('not a url: http://[broken'), null);
});

test('extractPairingCode: the returned code always parses with parseCode', () => {
  for (const text of [CODE, `http://100.74.1.2:8787/#pair=${CODE}`, `http://100.74.1.2:8787/?pair=${CODE}`]) {
    const code = extractPairingCode(text);
    assert.ok(code, text);
    assert.deepEqual(parseCode(code), { bases: ['http://100.74.1.2:8787'], token: TOKEN });
  }
});

// ---- decoding a real QR code ----
// qr-image (already installed under app/node_modules, a dependency of evenhub-cli) makes the QR matrix; the pixels are drawn here.
const appRequire = createRequire(new URL('../app/package.json', import.meta.url));
const qrMatrix = appRequire('qr-image').matrix;

function renderQr(text, { scale = 6, margin = 4, invert = false } = {}) {
  const m = qrMatrix(text, 'M');
  const px = (m.length + margin * 2) * scale;
  const data = new Uint8ClampedArray(px * px * 4).fill(255);
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const mx = Math.floor(x / scale) - margin;
      const my = Math.floor(y / scale) - margin;
      let dark = my >= 0 && mx >= 0 && my < m.length && mx < m.length && !!m[my][mx];
      if (invert) dark = !dark;
      if (dark) data.fill(0, (y * px + x) * 4, (y * px + x) * 4 + 3);
    }
  }
  return { data, width: px, height: px };
}

test('decodeImageData reads a rendered QR code (with quiet zone)', () => {
  const img = renderQr(`http://100.74.1.2:8787/#pair=${CODE}`);
  assert.equal(decodeImageData(img.data, img.width, img.height), `http://100.74.1.2:8787/#pair=${CODE}`);
});

test('decodeImageData reads an inverted (light on dark) QR code too', () => {
  const img = renderQr(CODE, { invert: true });
  assert.equal(decodeImageData(img.data, img.width, img.height), CODE);
});

test('decodeImageData returns null for an image without a QR code', () => {
  const blank = { data: new Uint8ClampedArray(200 * 200 * 4).fill(255), width: 200, height: 200 };
  assert.equal(decodeImageData(blank.data, blank.width, blank.height), null);
});

test('a rendered pairing QR round-trips through decodeImageData → extractPairingCode', () => {
  for (const text of [CODE, `http://100.74.1.2:8787/#pair=${CODE}`, `http://100.74.1.2:8787/?pair=${encodeURIComponent(CODE)}`]) {
    const img = renderQr(text, { scale: 5 });
    const read = decodeImageData(img.data, img.width, img.height);
    assert.equal(extractPairingCode(read), CODE, text.slice(0, 40));
  }
});

test('a QR that is not a pairing code is decoded but rejected by extractPairingCode', () => {
  const img = renderQr('https://example.com/some-page');
  const read = decodeImageData(img.data, img.width, img.height);
  assert.equal(read, 'https://example.com/some-page');
  assert.equal(extractPairingCode(read), null);
});

// A phone photo of a monitor: the QR is one part of a larger, low-contrast picture. The browser decodes the centre 60% crop (qr-scan.ts),
// so the crop is made here in the test (the crop helper itself lives in the browser code).
function photoOf(qr, W, H, bg) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = bg;
    data[i * 4 + 3] = 255;
  }
  const ox = Math.floor((W - qr.width) / 2);
  const oy = Math.floor((H - qr.height) / 2);
  for (let y = 0; y < qr.height; y++) {
    const src = y * qr.width * 4;
    data.set(qr.data.subarray(src, src + qr.width * 4), ((oy + y) * W + ox) * 4);
  }
  return { data, width: W, height: H };
}
function centerCrop(img, frac = 0.6) {
  const side = Math.round(Math.min(img.width, img.height) * frac);
  const sx = Math.round((img.width - side) / 2);
  const sy = Math.round((img.height - side) / 2);
  const out = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    const src = ((sy + y) * img.width + sx) * 4;
    out.set(img.data.subarray(src, src + side * 4), y * side * 4);
  }
  return { data: out, width: side, height: side };
}

test('an inverted QR in the middle of a larger photo (a monitor) is decoded from the centre 60% crop', () => {
  const qr = renderQr(CODE, { scale: 6, invert: true });
  const photo = photoOf(qr, 1000, 800, 180);
  const crop = centerCrop(photo);
  assert.equal(decodeImageData(crop.data, crop.width, crop.height), CODE);
});

// ---- SDK image → data URL ----
test('assetToDataUrl: raw base64 with a mimeType becomes a data URL', () => {
  assert.equal(assetToDataUrl({ base64: 'QUJD', mimeType: 'image/png' }), 'data:image/png;base64,QUJD');
});

test('assetToDataUrl: a missing mimeType falls back to image/jpeg', () => {
  assert.equal(assetToDataUrl({ base64: 'QUJD' }), 'data:image/jpeg;base64,QUJD');
});

test('assetToDataUrl: an already-prefixed data: URL is returned unchanged', () => {
  const u = 'data:image/png;base64,QUJD';
  assert.equal(assetToDataUrl({ base64: u, mimeType: 'image/jpeg' }), u);
});

test('assetToDataUrl: empty or missing base64 gives null', () => {
  assert.equal(assetToDataUrl({}), null);
  assert.equal(assetToDataUrl({ base64: '', mimeType: 'image/png' }), null);
  assert.equal(assetToDataUrl({ base64: ' \n\t ' }), null);
  assert.equal(assetToDataUrl(null), null);
  assert.equal(assetToDataUrl(undefined), null);
});

test('assetToDataUrl: whitespace and newlines inside the base64 are removed', () => {
  assert.equal(assetToDataUrl({ base64: '  QU\nJ\r\n D \t', mimeType: 'image/png' }), 'data:image/png;base64,QUJD');
});

// ---- page, manifest and i18n wiring ----
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const LANGS = ['ja', 'en', 'ko', 'zh', 'es', 'fr', 'de'];
const NEW_KEYS = ['qrScan', 'qrPhoto', 'qrDecoding', 'qrNotPairing', 'qrNoQrSized', 'qrCaptureFailed', 'qrPaired', 'qrPhotoFailed'];

test('app/index.html: scan and photo buttons under the code field, a status line, a camera input (capture) and an album input (no capture), no live scanner', () => {
  const html = read('../app/index.html');
  assert.match(html, /<button type="button" id="qrScan"[^>]*data-i18n="qrScan"/);
  assert.match(html, /<button type="button" id="qrPhoto"[^>]*data-i18n="qrPhoto"/);
  assert.match(html, /<div id="qrStatus"/);
  const camera = html.match(/<input[^>]*id="qrFile"[^>]*>/)?.[0] ?? '';
  assert.match(camera, /accept="image\/\*"/);
  assert.match(camera, /capture="environment"/);
  const album = html.match(/<input[^>]*id="qrAlbumFile"[^>]*>/)?.[0] ?? '';
  assert.match(album, /accept="image\/\*"/);
  assert.doesNotMatch(album, /capture/);
  assert.doesNotMatch(html, /<video\b/);
  assert.doesNotMatch(html, /id="qrVideo"/);
  assert.doesNotMatch(html, /id="qrScanner"/);
  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none !important;?\s*\}/);
});

test('app/src/qr-scan.ts no longer uses the WebView-blocked getUserMedia camera', () => {
  assert.doesNotMatch(read('../app/src/qr-scan.ts'), /getUserMedia/);
});

test('every i18n dictionary (ja en ko zh es fr de) has the QR keys', () => {
  const src = read('../app/src/i18n.ts');
  for (const lang of LANGS) {
    const start = src.indexOf(`  ${lang}: {`);
    assert.ok(start >= 0, lang);
    const body = src.slice(start, src.indexOf('\n  },', start));
    const keys = new Set([...body.matchAll(/^    (\w+):/gm)].map((m) => m[1]));
    for (const k of NEW_KEYS) assert.ok(keys.has(k), `${lang} is missing ${k}`);
  }
});

test('app/app.json asks for the camera and album permissions and keeps network and g2-microphone', () => {
  const meta = JSON.parse(read('../app/app.json'));
  const perm = (name) => meta.permissions.find((p) => p.name === name);
  assert.ok(perm('camera')?.desc, 'camera');
  assert.ok(perm('album')?.desc, 'album');
  assert.ok(perm('network'), 'network kept');
  assert.ok(perm('g2-microphone'), 'g2-microphone kept');
});
