// The phone page (the Even app webview): drives the real app/src/main.ts against a small fake DOM + fake bridge HTTP API.
// Covers the session buttons (up / down / Hide / Delete), the default-workspace dropdown and workspace creation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE_SDK = `
class Box { constructor(d) { Object.assign(this, d); } }
export class CreateStartUpPageContainer extends Box {}
export class RebuildPageContainer extends Box {}
export class TextContainerProperty extends Box {}
export class TextContainerUpgrade extends Box {}
export class ListContainerProperty extends Box {}
export class ListItemContainerProperty extends Box {}
export const AudioInputSource = { Glasses: 'glasses' };
export const OsEventTypeList = { CLICK_EVENT: 0, DOUBLE_CLICK_EVENT: 3, LONG_PRESS_EVENT: 9, LONG_PRESS_RELEASE_EVENT: 10, fromJson: (r) => r };
export const waitForEvenAppBridge = async () => globalThis.__bridge;
`;
register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === '@evenrealities/even_hub_sdk') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(FAKE_SDK)}), shortCircuit: true };
  try { return await next(spec, ctx); } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND' && /^\\.\\.?\\//.test(spec) && !/\\.\\w+$/.test(spec)) return next(spec + '.ts', ctx);
    throw e;
  }
}`),
);
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => {
  const h = realSetInterval(...a);
  h.unref?.();
  return h;
};

// ---- fake DOM: elements keep children / listeners so the tests can read the rows and press the buttons ----
class El {
  constructor(tag, id = '') {
    Object.assign(this, { tag, id, children: [], listeners: {}, style: {}, attrs: {}, value: '', textContent: '', disabled: false, checked: false, dataset: {} });
  }
  append(...c) {
    this.children.push(...c);
  }
  replaceChildren(...c) {
    this.children = c;
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  addEventListener(type, f) {
    this.listeners[type] = f;
  }
  press() {
    return this.listeners.click?.();
  }
}
const els = {};
globalThis.document = {
  documentElement: {},
  querySelectorAll: () => [],
  getElementById: (id) => (els[id] ??= new El('el', id)),
  createElement: (tag) => new El(tag),
};
globalThis.location = { search: '', hash: '' };
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });
let confirmAnswer = true;
const confirms = [];
globalThis.window = { confirm: (m) => (confirms.push(m), confirmAnswer) };

const walk = (e) => [e, ...e.children.flatMap(walk)];
const buttons = (row) => walk(row).filter((x) => x.tag === 'button');
const rowsOf = (id) => els[id]?.children ?? [];
const rowText = (row) => walk(row).find((x) => x.tag === 'span' && x.textContent)?.textContent ?? '';
const btn = (row, label) => buttons(row).find((b) => b.textContent === label);
const labels = (row) => buttons(row).map((b) => b.textContent);

const store = { code: 'http://100.64.0.5:8787#testtoken123456', defaultWorkspace: '' };
globalThis.__bridge = {
  async createStartUpPageContainer() { return 0; },
  async rebuildPageContainer() { return true; },
  textContainerUpgrade: () => true,
  async audioControl() { return true; },
  getLocalStorage: async (k) => store[k] ?? '',
  setLocalStorage: async (k, v) => ((store[k] = v), true),
  onEvenHubEvent() {},
  shutDownPageContainer() {},
};

// ---- fake bridge API ----
const T_CHAT = { handle: 'chat:00000000-0000-4000-8000-000000000001', title: 'a chat', agent: 'claude', state: 'idle', kind: 'chat' };
const T_TERM = { handle: 'term_aaaaaaaa-0000', title: 'a terminal', agent: 'codex', state: 'busy', kind: 'terminal' };
const state = { hidden: new Set(), closed: new Set(), order: [T_CHAT.handle, T_TERM.handle], calls: [], workspaces: [{ id: 'ws1', name: 'my-app' }, { id: 'ws2', name: 'website' }], createError: null };
const res = (o, status = 200) => ({ ok: status < 400, status, statusText: 'x', json: async () => o });
const posted = (key) => state.calls.filter((c) => c.key === key).map((c) => JSON.parse(c.body));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const key = `${init.method || 'GET'} ${u.pathname}`;
  state.calls.push({ key, body: init.body });
  const body = init.body ? JSON.parse(init.body) : {};
  const all = () => [T_CHAT, T_TERM].filter((t) => !state.closed.has(t.handle));
  switch (key) {
    case 'GET /healthz':
      return res({ ok: true });
    case 'GET /api/threads': {
      const active = all().filter((t) => !state.hidden.has(t.handle));
      return res(u.searchParams.get('includeHidden') === '1' ? [...active.map((t) => ({ ...t, hidden: false })), ...all().filter((t) => state.hidden.has(t.handle)).map((t) => ({ ...t, hidden: true }))] : active);
    }
    case 'POST /api/hide':
      state.hidden.add(body.handle);
      return res({ hidden: state.hidden.size });
    case 'POST /api/unhide':
      state.hidden.delete(body.handle);
      return res({ hidden: state.hidden.size });
    case 'POST /api/unhide-all':
      state.hidden.clear();
      return res({ hidden: 0 });
    case 'POST /api/close':
      state.closed.add(body.handle);
      return res({ closed: true });
    case 'POST /api/move':
      return res({ position: 1, total: 2 });
    case 'GET /api/workspaces':
      return res(state.workspaces);
    case 'GET /api/repos':
      return res([{ id: 'repo1', name: 'sap-app', path: 'C:/w/sap-app', kind: 'git' }, { id: 'repo2', name: 'notes', path: 'C:/w/notes', kind: 'folder' }]);
    case 'POST /api/workspaces/create': {
      if (state.createError) return res({ error: state.createError }, 400);
      const ws = { id: `new-${state.workspaces.length}`, name: body.mode === 'worktree' ? `sap-app:${body.name}` : String(body.path).split(/[\\/]/).pop() };
      state.workspaces.push({ id: ws.id, name: ws.name });
      return res({ id: ws.id, workspace: ws });
    }
    default:
      return res({ error: `unmocked ${key}` }, 404);
  }
};

const until = async (f, what, ms = 3000) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) assert.fail(`timeout waiting for: ${what}`);
    await sleep(10);
  }
};
const select = () => els.defaultWorkspace;
const optionTexts = (sel) => sel.children.map((o) => [o.value, o.textContent]);

test('phone page', async (t) => {
  // inputs the tests type into exist from the start (the app looks them up lazily)
  for (const id of ['wsName', 'wsPath', 'wsKind', 'wsRepo', 'wsMsg', 'wsCreate', 'wsAdd']) document.getElementById(id);
  store.defaultWorkspace = 'ws2';
  await import('../app/src/main.ts');
  await until(() => rowsOf('orderList').length === 2 && select()?.children.length === 3, 'phone page loaded');

  await t.test('every visible session has up / down / Hide; only the terminal has Delete (the chat cannot be deleted)', () => {
    const [chat, term] = rowsOf('orderList');
    assert.match(rowText(chat), /^1\. a chat \[claude chat\]$/);
    assert.deepEqual(labels(chat), ['↑', '↓', 'Hide']);
    assert.deepEqual(labels(term), ['↑', '↓', 'Hide', 'Delete']);
    assert.equal(btn(chat, '↑').disabled, true, 'first row cannot move up');
    assert.equal(btn(term, '↓').disabled, true, 'last row cannot move down');
    assert.equal(btn(chat, '↑').attrs['aria-label'], 'Up');
  });

  await t.test('Hide: POST /api/hide with handle + title, then both lists are refreshed', async () => {
    const before = state.calls.length;
    await btn(rowsOf('orderList')[0], 'Hide').press();
    await until(() => rowsOf('orderList').length === 1 && rowsOf('hiddenList').length === 2, 'lists refreshed');
    assert.deepEqual(posted('POST /api/hide'), [{ handle: T_CHAT.handle, title: 'a chat' }]);
    assert.ok(state.calls.slice(before).some((c) => c.key === 'GET /api/threads'), 'visible + hidden lists re-read');
    assert.match(rowText(rowsOf('hiddenList')[0]), /1/);
    assert.deepEqual(labels(rowsOf('hiddenList')[1]), ['Restore']);
    await btn(rowsOf('hiddenList')[1], 'Restore').press();
    await until(() => rowsOf('orderList').length === 2, 'restored');
    assert.deepEqual(posted('POST /api/unhide'), [{ handle: T_CHAT.handle }]);
  });

  await t.test('Delete: cancelled confirm does nothing; confirmed one closes the terminal (POST /api/close) and refreshes', async () => {
    const term = () => rowsOf('orderList').find((r) => rowText(r).includes('a terminal'));
    confirmAnswer = false;
    await btn(term(), 'Delete').press();
    await sleep(60);
    assert.equal(posted('POST /api/close').length, 0);
    assert.equal(confirms.length, 1);
    assert.match(confirms[0], /terminal and the agent running in it will be closed/);
    assert.match(confirms[0], /a terminal/);
    confirmAnswer = true;
    await btn(term(), 'Delete').press();
    await until(() => rowsOf('orderList').length === 1, 'terminal gone');
    assert.deepEqual(posted('POST /api/close'), [{ handle: T_TERM.handle }]);
    assert.equal(posted('POST /api/hide').length, 1, 'Delete did not hide anything');
  });

  await t.test('Unhide all still works', async () => {
    state.hidden.add(T_CHAT.handle);
    await els.unhide.press();
    await sleep(60);
    assert.equal(state.calls.filter((c) => c.key === 'POST /api/unhide-all').length, 1);
  });

  await t.test('default workspace dropdown: "Ask on G2" first, then each workspace; the saved id is selected', () => {
    assert.deepEqual(optionTexts(select()), [['', 'Ask on G2'], ['ws1', 'my-app'], ['ws2', 'website']]);
    assert.equal(select().value, 'ws2');
  });

  await t.test('choosing a default saves it with setLocalStorage; choosing "Ask on G2" saves an empty value', async () => {
    select().value = 'ws1';
    await select().listeners.change();
    assert.equal(store.defaultWorkspace, 'ws1');
    select().value = '';
    await select().listeners.change();
    assert.equal(store.defaultWorkspace, '');
  });

  await t.test('create workspace: only git projects are offered; a bad name is refused locally; success selects + saves the new workspace', async () => {
    assert.deepEqual(optionTexts(els.wsRepo), [['repo1', 'sap-app']]);
    els.wsRepo.value = 'repo1';
    for (const bad of ['', 'a b', '-x', '../x', 'x.lock']) {
      els.wsName.value = bad;
      await els.wsCreate.press();
      assert.match(els.wsMsg.textContent, /Name: letters, digits/, JSON.stringify(bad));
    }
    assert.equal(posted('POST /api/workspaces/create').length, 0);
    els.wsName.value = 'feat-x';
    await els.wsCreate.press();
    await until(() => store.defaultWorkspace === 'new-2', 'new workspace saved as the default');
    assert.deepEqual(posted('POST /api/workspaces/create'), [{ mode: 'worktree', repoId: 'repo1', name: 'feat-x' }]);
    assert.equal(select().value, 'new-2');
    assert.deepEqual(optionTexts(select()).at(-1), ['new-2', 'sap-app:feat-x']);
    assert.match(els.wsMsg.textContent, /Created: sap-app:feat-x/);
    assert.equal(els.wsName.value, '', 'input cleared');
    assert.equal(els.wsCreate.disabled, false);
  });

  await t.test('create workspace: a bridge error is shown inline and the default does not change', async () => {
    state.createError = 'unknown repo';
    els.wsName.value = 'other';
    await els.wsCreate.press();
    assert.equal(els.wsMsg.textContent, 'unknown repo');
    assert.equal(els.wsMsg.style.color, '#f88');
    assert.equal(store.defaultWorkspace, 'new-2');
    assert.equal(els.wsCreate.disabled, false);
    state.createError = null;
  });

  await t.test('add an existing folder: relative paths are refused locally; an absolute one is sent with its kind', async () => {
    const n = posted('POST /api/workspaces/create').length;
    els.wsPath.value = 'relative\\dir';
    await els.wsAdd.press();
    assert.equal(posted('POST /api/workspaces/create').length, n);
    assert.match(els.wsMsg.textContent, /absolute path/);
    els.wsPath.value = 'C:\\Users\\me\\notes';
    els.wsKind.value = 'folder';
    await els.wsAdd.press();
    await until(() => posted('POST /api/workspaces/create').length === n + 1, 'folder request');
    assert.deepEqual(posted('POST /api/workspaces/create').at(-1), { mode: 'folder', path: 'C:\\Users\\me\\notes', kind: 'folder' });
    await until(() => store.defaultWorkspace === 'new-3', 'folder workspace saved as default');
    assert.match(els.wsMsg.textContent, /Added: notes/);
  });

  await t.test('the usage section is gone: no usage elements, and the page never asks the bridge for /api/usage', async () => {
    assert.equal(els.usageList, undefined);
    assert.equal(els.usageRefresh, undefined);
    await sleep(60);
    assert.equal(state.calls.filter((c) => c.key === 'GET /api/usage').length, 0);
  });

  await t.test('a saved default that no longer exists is shown as "Ask on G2" (after reconnecting)', async () => {
    store.defaultWorkspace = 'deleted';
    await els.conn.listeners.submit({ preventDefault() {} });
    await until(() => select().value === '' && select().children.length >= 3, 'dropdown reloaded');
    assert.ok(select().children.every((o) => o.value !== 'deleted'));
    assert.equal(select().children[0].textContent, 'Ask on G2');
  });
});
