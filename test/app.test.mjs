// アプリ側の純粋な処理のテスト(Node 22.6+ は .ts を直接読める)。実行: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCode, buildCode, normalizeBase, isAllowedHost } from '../app/src/pairing.ts';

const b64 = (o) => 'eho2.' + Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = 'abcDEF123_-xyzABC789';

test('parseCode: eho2 code with several bases', () => {
  const p = parseCode(b64({ b: ['https://pc.tail1234.ts.net', 'http://100.74.1.2:8787'], k: TOKEN }));
  assert.deepEqual(p, { bases: ['https://pc.tail1234.ts.net', 'http://100.74.1.2:8787'], token: TOKEN });
});

test('parseCode: manual url#token and "url token"', () => {
  assert.deepEqual(parseCode(`http://100.64.0.5:8787#${TOKEN}`), { bases: ['http://100.64.0.5:8787'], token: TOKEN });
  assert.deepEqual(parseCode(`100.100.0.1:8787 ${TOKEN}`), { bases: ['http://100.100.0.1:8787'], token: TOKEN });
});

test('parseCode: rejects non-Tailscale hosts (no trycloudflare / public IPs)', () => {
  assert.equal(parseCode(b64({ b: ['https://abc.trycloudflare.com'], k: TOKEN })), null);
  assert.equal(parseCode(b64({ b: ['http://8.8.8.8:8787'], k: TOKEN })), null);
  assert.equal(parseCode(b64({ b: ['http://192.168.0.2:8787'], k: TOKEN })), null);
  assert.equal(parseCode(`http://100.200.0.1:8787#${TOKEN}`), null); // 100.128+ は Tailscale 帯ではない
  assert.equal(parseCode('eho1.topic.token'), null); // 旧形式(ntfy)は受け付けない
  assert.equal(parseCode('demo'), null);
});

test('parseCode: rejects bad tokens and garbage', () => {
  assert.equal(parseCode(b64({ b: ['http://100.64.0.5:8787'], k: 'short' })), null);
  assert.equal(parseCode('eho2.%%%%'), null);
  assert.equal(parseCode(''), null);
});

test('buildCode roundtrip', () => {
  const code = buildCode('100.101.102.103:8787', TOKEN);
  assert.deepEqual(parseCode(code), { bases: ['http://100.101.102.103:8787'], token: TOKEN });
  assert.equal(buildCode('http://example.com', TOKEN), null);
});

test('normalizeBase / isAllowedHost', () => {
  assert.equal(normalizeBase('host.tail1.ts.net'), 'https://host.tail1.ts.net');
  assert.equal(normalizeBase('http://100.101.102.103:8787/'), 'http://100.101.102.103:8787');
  assert.equal(normalizeBase('ftp://100.101.102.103'), null);
  assert.ok(isAllowedHost('127.0.0.1'));
  assert.ok(!isAllowedHost('evil.ts.net.example.com'));
});

const read = (p) => import('node:fs').then((fs) => fs.readFileSync(new URL(p, import.meta.url), 'utf8'));
const LANGS = ['en', 'ja', 'ko', 'zh', 'es', 'fr', 'de'];

test('i18n dictionaries have identical keys in en / ja / ko / zh / es / fr / de', async () => {
  const src = await read('../app/src/i18n.ts');
  const keys = (lang) => {
    const start = src.indexOf(`  ${lang}: {`);
    const end = src.indexOf('\n  },', start);
    return [...src.slice(start, end).matchAll(/^    (\w+):/gm)].map((m) => m[1]).sort();
  };
  const ja = keys('ja');
  assert.ok(ja.length > 50);
  for (const l of LANGS) assert.deepEqual(keys(l), ja, l);
  assert.ok(!ja.includes('langLabel'), 'the language picker label is gone');
});

test('i18n: {n} placeholders match across languages for every key', async () => {
  const src = await read('../app/src/i18n.ts');
  const entries = (lang) => {
    const start = src.indexOf(`  ${lang}: {`);
    const body = src.slice(start, src.indexOf('\n  },', start));
    return Object.fromEntries([...body.matchAll(/^    (\w+): (.*),$/gm)].map((m) => [m[1], [...new Set(m[2].match(/\{\d\}/g) || [])].sort().join('')]));
  };
  const en = entries('en');
  for (const l of LANGS) assert.deepEqual(entries(l), en, l);
});

test('detectLang maps the OS / device locale: ko ja zh es fr de, everything else -> en', async () => {
  const { detectLang, deviceLang, langFromTag } = await import('../app/src/i18n.ts');
  const cases = { 'ko-KR': 'ko', ko: 'ko', 'ja-JP': 'ja', 'zh-CN': 'zh', 'zh-Hans-CN': 'zh', 'zh-TW': 'zh', 'es-MX': 'es', 'fr-CA': 'fr', 'de-AT': 'de', 'en-US': 'en', 'pt-BR': 'en', ru: 'en', '': 'en', 'DE_de': 'de' };
  for (const [tag, want] of Object.entries(cases)) assert.equal(detectLang([tag]), want, tag);
  assert.equal(detectLang('ja'), 'ja');
  assert.equal(detectLang(['pt-BR', 'fr-FR', 'de']), 'fr', 'first supported preference wins');
  assert.equal(detectLang([]), 'en');
  assert.equal(detectLang(undefined), 'en');
  assert.equal(detectLang(null), 'en');
  assert.equal(langFromTag('xx'), null);
  assert.ok(LANGS.includes(deviceLang()), 'always a supported language (Node >= 21 exposes navigator, older Node falls back to en)');
});

test('no manual language picker or stored override: UI follows navigator.languages and the app sends it to the bridge', async () => {
  const [html, main, api] = await Promise.all([read('../app/index.html'), read('../app/src/main.ts'), read('../app/src/api.ts')]);
  assert.doesNotMatch(html, /id="lang"|langLabel|<select/);
  assert.doesNotMatch(main, /getLocalStorage\('lang|setLocalStorage\('lang|langDefaultEn|\$\('lang'\)/);
  assert.match(main, /deviceLang\(\)/);
  assert.match(main, /setApiLang\(/);
  assert.match(await read('../app/src/i18n.ts'), /navigator\.languages/);
  assert.match(api, /lang=\$\{lang\}/);
});

test('demo mode has content for every language', async () => {
  const { demoCall } = await import('../app/src/demo.ts');
  for (const l of LANGS) {
    assert.equal(demoCall(l, 'GET', '/api/replies', {}).length, 6, l);
    assert.equal(demoCall(l, 'GET', '/api/prompts', {}).length, 3, l);
    assert.equal(demoCall(l, 'GET', '/api/threads', {}).length, 3, l);
  }
});

test('thread screen records in place (no screen switch / blanking)', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../app/src/main.ts', import.meta.url), 'utf8'));
  const a = src.indexOf('function thread(');
  const body = src.slice(a, src.indexOf('function replies(', a));
  assert.ok(body.includes('startRec') && body.includes('stopRec') && body.includes("tr('stRec'"));
  // the thread screen must never call show() again while recording / transcribing / sending (only the initial show(scr))
  assert.equal([...body.matchAll(/\bshow\(/g)].length, 1);
  assert.ok(!body.includes('record(t'));
  // empty transcription must not be sent
  assert.ok(body.includes("if (!heard) return idle(tr('notHeard'))"));
});

test('Manage sessions menu: restore hidden sessions and move sessions up/down from the glasses', async () => {
  const fs = await import('node:fs');
  const main = fs.readFileSync(new URL('../app/src/main.ts', import.meta.url), 'utf8');
  const a = main.indexOf('function manage()');
  const body = main.slice(a, main.indexOf('function usage()', a));
  assert.ok(body.includes('api.allThreads()') && body.includes("tr('hiddenTag')") && body.includes('hiddenMenu'));
  assert.ok(body.includes('api.unhide(') && body.includes('api.unhideAll()'));
  assert.ok(body.includes("api.move(t.handle, act)") && body.includes("'actUp'") && body.includes("'actDown'"));
  // hide + terminal-only close + cancel are still offered
  assert.ok(body.includes("'close'") && body.includes("t.kind === 'terminal'") && body.includes("tr('cancel')"));
  const api = fs.readFileSync(new URL('../app/src/api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes('includeHidden=1') && api.includes("'/api/move'"));
  // phone settings: Up/Down + per-session restore
  assert.ok(main.includes('api.move(x.handle') && main.includes('api.unhide(x.handle)'));
});
