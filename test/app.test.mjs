// アプリ側の純粋な処理のテスト(Node 22.6+ は .ts を直接読める)。実行: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCode, buildCode, normalizeBase, isAllowedHost } from '../app/src/pairing.ts';

const b64 = (o) => 'eho2.' + Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = 'abcDEF123_-xyzABC789';

test('parseCode: eho2 code with several bases', () => {
  const p = parseCode(b64({ b: ['https://pc.tail1234.ts.net', 'http://100.64.0.12:8787'], k: TOKEN }));
  assert.deepEqual(p, { bases: ['https://pc.tail1234.ts.net', 'http://100.64.0.12:8787'], token: TOKEN });
});

test('parseCode: manual url#token and "url token"', () => {
  assert.deepEqual(parseCode(`http://100.64.0.5:8787#${TOKEN}`), { bases: ['http://100.64.0.5:8787'], token: TOKEN });
  assert.deepEqual(parseCode(`100.64.0.10:8787 ${TOKEN}`), { bases: ['http://100.64.0.10:8787'], token: TOKEN });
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
  const code = buildCode('100.64.0.11:8787', TOKEN);
  assert.deepEqual(parseCode(code), { bases: ['http://100.64.0.11:8787'], token: TOKEN });
  assert.equal(buildCode('http://example.com', TOKEN), null);
});

test('normalizeBase / isAllowedHost', () => {
  assert.equal(normalizeBase('host.tail1.ts.net'), 'https://host.tail1.ts.net');
  assert.equal(normalizeBase('http://100.64.0.11:8787/'), 'http://100.64.0.11:8787');
  assert.equal(normalizeBase('ftp://100.64.0.11'), null);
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
  assert.doesNotMatch(html, /id="lang"|langLabel|id="language/);
  assert.doesNotMatch(main, /getLocalStorage\('lang|setLocalStorage\('lang|langDefaultEn|\$\('lang'\)/);
  assert.match(main, /deviceLang\(\)/);
  assert.match(main, /setApiLang\(/);
  assert.match(await read('../app/src/i18n.ts'), /navigator\.languages/);
  assert.match(api, /lang=\$\{lang\}/);
});

test('the preset reply menu option is gone: no checkbox, no i18n string, no opts.menu wiring', async () => {
  const [html, main, i18n] = await Promise.all([read('../app/index.html'), read('../app/src/main.ts'), read('../app/src/i18n.ts')]);
  assert.doesNotMatch(html, /optMenu/);
  assert.doesNotMatch(main, /optMenu|opts\.menu|'Menu'/);
  assert.doesNotMatch(i18n, /optMenu/);
  assert.match(html, /id="optConfirm"/);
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

test('G2 session actions: long-press menu (move, hide, terminal-only close); the home list has no Usage / Manage rows', async () => {
  const fs = await import('node:fs');
  const main = fs.readFileSync(new URL('../app/src/main.ts', import.meta.url), 'utf8');
  const home = main.slice(main.indexOf('function home()'), main.indexOf('// banner:'));
  assert.ok(home.includes("items: [tr('newSession'), ...threads.map("));
  assert.doesNotMatch(home, /tr\('usage'\)|tr\('manage'\)|usage\(\)|manage\(\)/);
  assert.equal([...home.matchAll(/threads\[i - 1\]/g)].length, 2, 'onPick and onLong both map row i to session i-1');
  assert.doesNotMatch(home, /i - 3/);
  const a = main.indexOf('function actionMenu(');
  const body = main.slice(a, main.indexOf('function confirmAction(', a));
  assert.ok(body.includes('api.allThreads()'));
  assert.ok(body.includes("api.move(t.handle, act)") && body.includes("'actUp'") && body.includes("'actDown'"));
  // hide + terminal-only close + cancel are still offered
  assert.ok(body.includes("'close'") && body.includes("t.kind === 'terminal'") && body.includes("tr('cancel')"));
  const api = fs.readFileSync(new URL('../app/src/api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes('includeHidden=1') && api.includes("'/api/move'"));
  // phone page: Up/Down + Hide + terminal-only Delete (with confirm) + per-session restore + Unhide all
  assert.ok(main.includes('api.move(x.handle') && main.includes('api.hide(x.handle') && main.includes('api.closeTerminal(x.handle)'));
  assert.ok(main.includes("x.kind === 'terminal'") && main.includes('window.confirm('));
  assert.ok(main.includes('api.unhide(x.handle)') && main.includes('api.unhideAll()'));
});

test('usageRows: only entries with a provider; ok ones show 5h / weekly, the rest are listed as unavailable', async () => {
  const { usageRows } = await import('../app/src/text.ts');
  const u = {
    claude: { provider: 'claude', status: 'ok', session: { usedPercent: 12, resetDescription: '3:00 PM' }, weekly: { usedPercent: 30, resetDescription: 'Sat' } },
    codex: { provider: 'codex', status: 'ok', session: null, weekly: { usedPercent: 55, resetDescription: 'Mon' } },
    gemini: { provider: 'gemini', status: 'ok' },
    copilot: { provider: 'copilot', status: 'unavailable' },
    someFlag: true,
    other: { note: 'no provider key' },
  };
  const { rows, unavailable } = usageRows(u, { weekly: 'week', noInfo: 'n/a' });
  assert.deepEqual(rows, [
    { name: 'claude', text: '5h 12% (3:00 PM) / week 30% (Sat)' },
    { name: 'codex', text: 'week 55% (Mon)' },
    { name: 'gemini', text: 'n/a' },
  ]);
  assert.deepEqual(unavailable, ['copilot']);
  assert.deepEqual(usageRows({}, { weekly: 'w', noInfo: 'n' }), { rows: [], unavailable: [] });
});

test('wrapRows splits into display rows with the tailRows width estimate and keeps blank lines', async () => {
  const { wrapRows } = await import('../app/src/text.ts');
  assert.deepEqual(wrapRows('a\n\nb'), ['a', '', 'b']);
  assert.deepEqual(wrapRows(''), ['']);
  assert.deepEqual(wrapRows('x'.repeat(54)), ['x'.repeat(54)]);
  assert.deepEqual(wrapRows('x'.repeat(120)), ['x'.repeat(54), 'x'.repeat(54), 'x'.repeat(12)]);
  // wide characters count 2: 27 per row
  assert.deepEqual(wrapRows('あ'.repeat(60)).map((r) => r.length), [27, 27, 6]);
  // wraps at a space instead of in the middle of a word
  const rows = wrapRows(`${'word '.repeat(10)}${'abcdef '.repeat(5)}`);
  assert.ok(rows.every((r) => !r.startsWith(' ') && [...r].length <= 54));
  assert.equal(rows.join(' ').replace(/\s+/g, ' ').trim(), `${'word '.repeat(10)}${'abcdef '.repeat(5)}`.trim());
  // rows count equals what tailRows would count for plain lines
  assert.equal(wrapRows('x'.repeat(55)).length, 2);
});

test('scrollWindow: offset counts rows from the bottom, is clamped, and the result fits maxBytes', async () => {
  const { scrollWindow } = await import('../app/src/text.ts');
  const rows = Array.from({ length: 30 }, (_, i) => `r${i + 1}`);
  const bottom = scrollWindow(rows, 0);
  assert.deepEqual([bottom.offset, bottom.total, bottom.maxOffset], [0, 30, 22]);
  assert.equal(bottom.text, rows.slice(22).join('\n'));
  assert.equal(scrollWindow(rows, 5).text, rows.slice(17, 25).join('\n'));
  assert.equal(scrollWindow(rows, -3).offset, 0); // below the bottom -> bottom
  const top = scrollWindow(rows, 999);
  assert.equal(top.offset, 22);
  assert.equal(top.text, rows.slice(0, 8).join('\n'));
  assert.equal(scrollWindow(rows, NaN).offset, 0);
  // fewer rows than the window
  assert.deepEqual(scrollWindow(['a', 'b'], 4), { text: 'a\nb', offset: 0, total: 2, maxOffset: 0 });
  assert.deepEqual(scrollWindow([], 0), { text: '', offset: 0, total: 0, maxOffset: 0 });
  // byte limit: trimmed from the top, newest rows kept
  const wide = Array.from({ length: 8 }, (_, i) => `${i}` + '😀'.repeat(53));
  const w = scrollWindow(wide, 0, 8, 999);
  assert.ok(new TextEncoder().encode(w.text).length <= 999);
  assert.ok(w.text.endsWith(wide[7]) && w.text.startsWith('…'));
});

test('anchorOffset keeps the visible rows still when rows are appended or dropped', async () => {
  const { anchorOffset, scrollWindow } = await import('../app/src/text.ts');
  const mk = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `r${a + i}`);
  const prev = mk(1, 40);
  assert.equal(anchorOffset(prev, mk(1, 46), 0), 0); // pinned to the bottom
  const view = (rows, off) => scrollWindow(rows, off).text;
  const off = anchorOffset(prev, mk(1, 46), 10);
  assert.equal(off, 16);
  assert.equal(view(mk(1, 46), off), view(prev, 10));
  // older rows dropped at the top and new ones appended
  const next = mk(5, 48);
  assert.equal(view(next, anchorOffset(prev, next, 10)), view(prev, 10));
  // unchanged
  assert.equal(anchorOffset(prev, prev, 7), 7);
  // anchor content gone: falls back to the row count difference
  assert.equal(anchorOffset(prev, mk(100, 143), 10), 14);
});

test('i18n: the new phone-page strings exist in every language and are not copies of English (except shared words)', async () => {
  const src = await read('../app/src/i18n.ts');
  const entries = (lang) => {
    const start = src.indexOf(`  ${lang}: {`);
    const body = src.slice(start, src.indexOf('\n  },', start));
    return Object.fromEntries([...body.matchAll(/^    (\w+): (.*),$/gm)].map((m) => [m[1], m[2]]));
  };
  const KEYS = ['btnHide', 'btnDelete', 'confirmDelete', 'defaultWsTitle', 'askOnG2', 'wsCreateTitle', 'wsCreate', 'wsAdd', 'defaultWsHint', 'wsWorktreeHelp', 'wsFolderHelp', 'wsBadName', 'wsCreated'];
  const en = entries('en');
  for (const l of LANGS) {
    const e = entries(l);
    for (const k of KEYS) assert.ok(e[k], `${l}.${k}`);
    if (l !== 'en') for (const k of ['btnHide', 'btnDelete', 'confirmDelete', 'defaultWsTitle', 'askOnG2', 'wsCreateTitle', 'defaultWsHint', 'wsWorktreeHelp', 'wsFolderHelp']) assert.notEqual(e[k], en[k], `${l}.${k} is translated`);
    // the G2 menu rows that moved to the phone page are gone from every dictionary
    assert.ok(!('usage' in e) && !('manageTitle' in e) && !('hiddenTag' in e), l);
    // the usage panel of the phone page was removed: its strings and the usage mention in the glasses help are gone too
    for (const k of ['usageTitle', 'usageNone', 'weekly', 'noInfo', 'unavailable', 'btnRefresh']) assert.ok(!(k in e), `${l}.${k} removed`);
    assert.doesNotMatch(e.opsList, USAGE_WORD[l], `${l}.opsList no longer mentions usage`);
  }
});

// Strings are read raw from i18n.ts (quotes included): strip the surrounding quote characters
const text = (e, k) => e[k].slice(1, -1);
const USAGE_WORD = { en: /usage/i, ja: /使用量/, ko: /사용량/, zh: /用量/, es: /\buso\b/i, fr: /utilisation/i, de: /Nutzung/ };
// "does not clone": a clone word in the folder help, plus a negation that is specific to each language
const CLONE_WORD = /clon|克隆|クローン|클론|klont/i;
const NEGATION = { en: /\bNOT\b/, ja: /はしません/, ko: /않/, zh: /不会/, es: /\bNO\b/, fr: /\bPAS\b/, de: /NICHTS/ };

test('phone page help texts: defaultWsHint names the "Ask on G2" choice and the live Orca CLI list; the folder help says it does not clone; both sit under their controls', async () => {
  const src = await read('../app/src/i18n.ts');
  const entries = (lang) => {
    const start = src.indexOf(`  ${lang}: {`);
    const body = src.slice(start, src.indexOf('\n  },', start));
    return Object.fromEntries([...body.matchAll(/^    (\w+): (.*),$/gm)].map((m) => [m[1], m[2]]));
  };
  for (const l of LANGS) {
    const e = entries(l);
    // the hint is read live from the PC's Orca CLI, and names the dropdown choice that does it
    assert.match(text(e, 'defaultWsHint'), /orca worktree list/, `${l}: live list from the Orca CLI`);
    assert.ok(text(e, 'defaultWsHint').includes(text(e, 'askOnG2')), `${l}: hint names "${text(e, 'askOnG2')}"`);
    // the worktree help says it creates a git worktree; the folder help says it registers an existing folder and never clones
    assert.match(text(e, 'wsWorktreeHelp'), /worktree/i, `${l}: worktree help`);
    assert.match(text(e, 'wsFolderHelp'), CLONE_WORD, `${l}: folder help mentions cloning`);
    assert.match(text(e, 'wsFolderHelp'), NEGATION[l], `${l}: folder help says it does NOT clone`);
  }
  assert.match(text(entries('en'), 'wsFolderHelp'), /does NOT clone/);
  assert.match(text(entries('ko'), 'wsFolderHelp'), /원격 Git 주소\(URL\)에서 저장소를 클론하거나 새 폴더를 내려받지 않으며/);
  assert.match(text(entries('ko'), 'defaultWsHint'), /"G2에서 선택"을 고르면 G2에서 "＋ 새 세션"을 열 때마다 PC의 Orca CLI\(orca worktree list\)에서 워크스페이스 목록을 실시간으로 읽어와/);

  const html = await read('../app/index.html');
  const at = (s) => {
    const i = html.indexOf(s);
    assert.ok(i >= 0, `index.html has ${s}`);
    return i;
  };
  assert.ok(at('id="wsCreate"') < at('data-i18n="wsWorktreeHelp"') && at('data-i18n="wsWorktreeHelp"') < at('data-i18n="wsFolderLabel"'), 'worktree help right under the create controls');
  assert.ok(at('id="wsAdd"') < at('data-i18n="wsFolderHelp"') && at('data-i18n="wsFolderHelp"') < at('id="wsMsg"'), 'folder help right under the add controls');
});

test('phone page HTML: the usage section is removed (no label, list or Refresh button)', async () => {
  const html = await read('../app/index.html');
  assert.doesNotMatch(html, /usageTitle|usageList|usageRefresh|btnRefresh/);
});

test('the help texts describe what the code does (bridge + app)', async () => {
  const main = await read('../app/src/main.ts');
  // "+ New session": the workspace list is fetched on every open; a saved default that still exists skips the step
  const newSession = main.slice(main.indexOf('function newSession()'), main.indexOf('function pickAgent('));
  assert.ok(newSession.includes('const ws = await api.workspaces();'));
  assert.ok(newSession.includes('const def = saved ? ws.find((w) => w.id === saved) : undefined;'));
  assert.ok(newSession.includes('if (def) return pickAgent(def, home);'));
  assert.ok(newSession.includes("title: tr('step1')"), 'otherwise the list is shown');
  const orca = await read('../bridge/orca.mjs');
  assert.ok(orca.includes("await orca(['worktree', 'list'])"), 'the list comes from `orca worktree list`');
  // worktrees: only git projects are offered (the same filter as the bridge refuses folder projects)
  assert.ok(main.includes("(await api.repos()).filter((r) => r.kind === 'git')"));
  assert.ok(orca.includes("if (repo.kind === 'folder') throw badRequest('folder projects have no worktrees; pick a git project');"));
  // folder add: an existing absolute directory, registered with `orca repo add`; nothing is cloned or downloaded
  const add = orca.slice(orca.indexOf('export async function addFolder('), orca.indexOf('\n}\n', orca.indexOf('export async function addFolder(')));
  assert.ok(add.includes("if (!st?.isDirectory()) throw badRequest('path is not an existing directory');"));
  assert.ok(add.includes("orca(['repo', 'add', '--path', dir, '--kind', kind]"));
  assert.doesNotMatch(add, /clone|download/i);
});

test('demo mode supports the voice new-session flow: promptText in, thread with that prompt out', async () => {
  const { demoCall } = await import('../app/src/demo.ts');
  for (const l of LANGS) {
    assert.deepEqual(demoCall(l, 'GET', '/api/capabilities', {}), { voice: true, voiceReason: null }, l);
    assert.equal(demoCall(l, 'POST', '/api/transcribe', new Uint8Array(4)).text.length > 0, true, l);
    const a = demoCall(l, 'POST', '/api/session', { workspaceId: 'demo-ws-1', agent: 'claude', model: 'default', promptText: '  fix the\n login  ' });
    assert.equal(a.sent, true, l);
    assert.equal(demoCall(l, 'GET', `/api/thread?handle=${a.handle}`, undefined).text, '> fix the login', l);
    const b = demoCall(l, 'POST', '/api/session', { workspaceId: 'demo-ws-1', agent: 'claude', model: 'default', promptText: '' });
    assert.equal(b.sent, false, l);
    assert.notEqual(a.handle, b.handle);
    assert.throws(() => demoCall(l, 'POST', '/api/session', { promptText: 5 }), /bad session request/, l);
  }
});

test('+ New Session: no preset prompt step, no launch/cancel confirm, no single-click exit (source guard; behaviour is in newsession.test.mjs)', async () => {
  const [main, api, i18n] = await Promise.all([read('../app/src/main.ts'), read('../app/src/api.ts'), read('../app/src/i18n.ts')]);
  const a = main.indexOf('function newSession()');
  const flow = main.slice(a, main.indexOf('// ---- 入力 ----', a));
  assert.doesNotMatch(flow, /api\.prompts|pickPrompt|confirm\(|tr\('launch'\)/);
  assert.match(flow, /promptText/);
  assert.match(flow, /api\.capabilities\(\)/);
  // no screen of the flow leaves on a single click: nothing here may define onClick except the voice step itself
  assert.equal([...flow.matchAll(/onClick:/g)].length, 1);
  assert.doesNotMatch(flow, /onClick: (home|newSession|back)/);
  assert.doesNotMatch(api, /prompts: \(\)/);
  assert.match(api, /promptText\?: string/);
  assert.doesNotMatch(i18n, /^    launch: /m);
  assert.equal([...i18n.matchAll(/^    newVoiceHint: /gm)].length, LANGS.length);
});
