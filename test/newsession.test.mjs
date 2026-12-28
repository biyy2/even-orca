// + New Session on the G2: drives the real app/src/main.ts headlessly (Node strips the TypeScript types) against a fake Even Hub
// bridge and a fake bridge HTTP API. Checks that a single click can never leave the flow and that the spoken first prompt reaches
// POST /api/session as promptText. Real glasses are not involved. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STALE = 760; // a little over STALE_CLICK_MS (700) in main.ts

// ---- fake Even Hub SDK (swapped in by a resolve hook) + extensionless ./x imports -> ./x.ts ----
const FAKE_SDK = `
const g = globalThis;
class Box { constructor(d) { Object.assign(this, d); } }
export class CreateStartUpPageContainer extends Box {}
export class RebuildPageContainer extends Box {}
export class TextContainerProperty extends Box {}
export class TextContainerUpgrade extends Box {}
export class ListContainerProperty extends Box {}
export class ListItemContainerProperty extends Box {}
export const AudioInputSource = { Glasses: 'glasses' };
export const OsEventTypeList = {
  CLICK_EVENT: 0, SCROLL_TOP_EVENT: 1, SCROLL_BOTTOM_EVENT: 2, DOUBLE_CLICK_EVENT: 3, LONG_PRESS_EVENT: 9, LONG_PRESS_RELEASE_EVENT: 10,
  fromJson(raw) { return typeof raw === 'number' ? raw : raw === 'DOUBLE_CLICK_EVENT' ? 3 : raw === 'CLICK_EVENT' ? 0 : undefined; },
};
export const waitForEvenAppBridge = async () => g.__bridge;
`;
const HOOKS = `
export async function resolve(spec, ctx, next) {
  if (spec === '@evenrealities/even_hub_sdk') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(FAKE_SDK)}), shortCircuit: true };
  try { return await next(spec, ctx); } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND' && /^\\.\\.?\\//.test(spec) && !/\\.\\w+$/.test(spec)) return next(spec + '.ts', ctx);
    throw e;
  }
}`;
register('data:text/javascript,' + encodeURIComponent(HOOKS));

// intervals of the app (thread polling, recording timer) must not keep the test process alive
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => {
  const h = realSetInterval(...a);
  h.unref?.();
  return h;
};

// ---- fake browser + glasses ----
const els = {}; // phone page elements by id (the options checkboxes keep their change listeners so the tests can toggle them)
const stub = (id) => {
  if (id && els[id]) return els[id];
  const el = { style: {}, value: '', checked: false, textContent: '', dataset: {}, disabled: false, listeners: {} };
  for (const m of ['append', 'replaceChildren', 'setAttribute']) el[m] = () => {};
  el.addEventListener = (type, f) => (el.listeners[type] = f);
  if (id) els[id] = el;
  return el;
};
async function setOption(id, on) {
  els[id].checked = on;
  await els[id].listeners.change();
}
globalThis.document = { documentElement: {}, querySelectorAll: () => [], getElementById: stub, createElement: () => stub() };
globalThis.location = { search: '' };
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const bridge = {
  head: '',
  body: '',
  list: null,
  audio: [],
  micOk: true,
  shutdown: 0,
  store: { code: 'http://100.64.0.5:8787#testtoken123456' },
  cb: null,
  heads: [], // every screen title shown, in order (to prove a step was never displayed)
  apply(p) {
    this.head = p.textObject[0].content;
    this.heads.push(this.head);
    if (p.listObject) {
      this.list = p.listObject[0].itemContainer.itemName;
      this.body = '';
    } else {
      this.list = null;
      this.body = p.textObject[1].content;
    }
  },
  async createStartUpPageContainer(p) {
    this.apply(p);
    return 0;
  },
  async rebuildPageContainer(p) {
    this.apply(p);
    return true;
  },
  textContainerUpgrade(u) {
    if (u.containerName === 'head') this.head = u.content;
    else this.body = u.content;
    return true;
  },
  async audioControl(on) {
    this.audio.push(on);
    return on ? this.micOk : true;
  },
  getLocalStorage: async (k) => bridge.store[k] ?? '',
  setLocalStorage: async (k, v) => ((bridge.store[k] = v), true),
  onEvenHubEvent(cb) {
    this.cb = cb;
  },
  shutDownPageContainer() {
    this.shutdown++;
  },
};
globalThis.__bridge = bridge;

// ---- fake bridge HTTP API ----
const api = { voice: true, transcribe: 'build the login page', session: null, calls: [], hold: {}, workspacesFail: false, workspaceList: null, providerList: null, providersFail: false, threadText: null };
const reset = () => {
  Object.assign(api, { voice: true, transcribe: 'build the login page', session: { handle: 'term_aaaaaaaa-1111', sent: true }, calls: [], hold: {}, workspacesFail: false, workspaceList: null, providerList: null, providersFail: false, threadText: null });
  bridge.store.defaultWorkspace = '';
  bridge.heads = [];
  bridge.micOk = true;
  bridge.audio = [];
};
const res = (o, status = 200) => ({ ok: status < 400, status, statusText: 'x', json: async () => o });
globalThis.fetch = async (url, init = {}) => {
  const key = `${init.method || 'GET'} ${new URL(url).pathname}`;
  api.calls.push({ key, body: init.body });
  if (api.hold[key]) await api.hold[key];
  switch (key) {
    case 'GET /healthz':
      return res({ ok: true });
    case 'GET /api/threads':
      return res([{ handle: 'term_aaaaaaaa-0000', title: 'old session', agent: 'claude', state: 'idle', kind: 'terminal' }]);
    case 'GET /api/capabilities':
      return res({ voice: api.voice, voiceReason: null });
    case 'GET /api/workspaces':
      return api.workspacesFail ? res({ error: 'orca is not running' }, 500) : res(api.workspaceList ?? [{ id: 'ws1', name: 'my-app' }]);
    case 'GET /api/providers':
      if (api.providersFail) return res({ error: 'providers down' }, 500);
      return res(api.providerList ?? [
        { id: 'claude', models: ['default', 'opus'], ok: true, note: '' },
        { id: 'codex', models: ['default'], ok: true, note: '' },
      ]);
    case 'POST /api/transcribe':
      return res({ text: api.transcribe });
    case 'POST /api/session':
      return api.session.error ? res({ error: api.session.error }, 500) : res(api.session);
    case 'GET /api/thread':
      return res({ text: api.threadText ?? 'hello from thread' });
    case 'POST /api/say':
      return res({ sent: JSON.parse(init.body).text });
    case 'GET /api/replies':
      return res(['1 (Yes)', 'Continue']);
    default:
      return res({ error: `unmocked ${key}` }, 404);
  }
};
const posted = (key) => api.calls.filter((c) => c.key === key);

// ---- helpers: what the glasses show, and the events they send ----
const until = async (f, what, ms = 3000) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) assert.fail(`timeout waiting for: ${what}\n  head=${JSON.stringify(bridge.head)} body=${JSON.stringify(bridge.body)} list=${JSON.stringify(bridge.list)}`);
    await sleep(10);
  }
};
const emit = (e) => bridge.cb(e);
const click = (i) => emit(bridge.list ? { listEvent: i ? { currentSelectItemIndex: i } : {} } : { textEvent: {} }); // CLICK(0) / index 0 are omitted on the wire
const long = (i) => emit({ listEvent: { eventType: 9, currentSelectItemIndex: i } });
const dbl = () => emit(bridge.list ? { listEvent: { eventType: 3 } } : { textEvent: { eventType: 3 } });
const onHead = (re) => until(() => re.test(bridge.head), `head ${re}`);
const STEP4 = /New 4\/4 First prompt/;
const HINT = /Click and speak your first instruction/;

// open + New session and walk to the voice step. agent 0 = claude (2 models), 1 = codex (1 model)
async function toVoice(agent = 0) {
  await onHead(/^Orca|\d+\/\d+/); // home
  click(0);
  await onHead(/New 1\/4/);
  click(0);
  await onHead(/New 2\/4/);
  click(agent);
  if (agent === 0) {
    await onHead(/New 3\/4/);
    click(0);
  }
  await onHead(STEP4);
}
async function toHome() {
  // leave whatever thread / step we are in using double-clicks only
  for (let i = 0; i < 6 && !(bridge.list && /^Orca|\d+\/\d+/.test(bridge.head) && bridge.list[0].includes('New session')); i++) {
    dbl();
    await sleep(60);
  }
}

test('+ New Session voice flow (headless app against a fake glasses bridge)', async (t) => {
  reset();
  await import('../app/src/main.ts');
  await until(() => bridge.cb && bridge.list?.[0]?.includes('New session'), 'home list');

  await t.test('workspace / agent / model lists: a single click only selects and moves forward', async () => {
    click(0);
    await onHead(/New 1\/4 Workspace/);
    assert.deepEqual(bridge.list, ['my-app']);
    click(0);
    await onHead(/New 2\/4 Agent/);
    click(0);
    await onHead(/New 3\/4 Model/);
    assert.equal(bridge.list.length, 2);
    click(1); // model "opus"
    await onHead(STEP4);
    assert.match(bridge.body, HINT);
    assert.equal(bridge.shutdown, 0);
    assert.equal(posted('POST /api/session').length, 0);
  });

  await t.test('no preset prompt list and no launch/cancel confirm anywhere in the flow', () => {
    const seen = [bridge.head, bridge.body, ...(bridge.list ?? [])].join('|');
    assert.doesNotMatch(seen, /Start without a prompt|Run tests|Summarize|Launch|Cancel/);
    assert.equal(posted('GET /api/prompts').length, 0);
  });

  await t.test('stale click right after entering the voice step is ignored; later click starts recording; stale click after that is ignored', async () => {
    click(); // leftover of the click that selected the model
    await sleep(50);
    assert.match(bridge.head, STEP4);
    assert.deepEqual(bridge.audio, []);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    assert.deepEqual(bridge.audio, [true]);
    click(); // duplicate right after the start: must not stop
    await sleep(50);
    assert.match(bridge.head, /● Recording/);
    assert.deepEqual(bridge.audio, [true]);
  });

  await t.test('second click stops, transcribes, starts the session with promptText and opens the new thread', async () => {
    await sleep(STALE);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await onHead(/^claude my-app/);
    assert.deepEqual(bridge.audio, [true, false]);
    assert.match(bridge.body, /hello from thread/);
    assert.equal(posted('POST /api/transcribe').length, 1);
    const [s] = posted('POST /api/session');
    assert.deepEqual(JSON.parse(s.body), { workspaceId: 'ws1', agent: 'claude', model: 'opus', promptText: 'build the login page' });
    assert.equal(bridge.shutdown, 0);
  });

  await t.test('double-click on the new thread goes back home (the only way out)', async () => {
    await toHome();
    assert.ok(bridge.list[0].includes('New session'));
  });

  await t.test('double-click: idle voice step -> agent step (single-model agent skips the model step)', async () => {
    reset();
    await toVoice(1);
    dbl();
    await onHead(/New 2\/4 Agent/);
    click(1);
    await onHead(STEP4);
    await toHome();
  });

  await t.test('double-click: idle voice step -> model step (several models)', async () => {
    reset();
    await toVoice(0);
    await sleep(STALE);
    dbl();
    await onHead(/New 3\/4 Model/);
    await toHome();
  });

  await t.test('double-click while recording cancels the recording (nothing sent), stays in the voice step; the next double-click goes back', async () => {
    reset();
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(30); // let the microphone start settle
    dbl();
    await until(() => STEP4.test(bridge.head) && HINT.test(bridge.body), 'idle voice step after cancel');
    assert.deepEqual(bridge.audio, [true, false]);
    assert.equal(posted('POST /api/transcribe').length, 0);
    assert.equal(posted('POST /api/session').length, 0);
    await sleep(STALE);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('nothing heard: stays in the voice step, click tries again, nothing is launched', async () => {
    reset();
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    click(); // no audio chunks arrived
    await until(() => /Could not hear anything/.test(bridge.body), 'notHeard');
    assert.match(bridge.head, STEP4);
    assert.match(bridge.body, HINT);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    assert.deepEqual(bridge.audio, [true, false, true]);
    assert.equal(posted('POST /api/session').length, 0);
    dbl();
    await until(() => STEP4.test(bridge.head), 'idle');
    await sleep(STALE);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('whisper returns empty text: same as nothing heard', async () => {
    reset();
    api.transcribe = '   ';
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await until(() => /Could not hear anything/.test(bridge.body), 'notHeard');
    assert.equal(posted('POST /api/session').length, 0);
    assert.match(bridge.head, STEP4);
    dbl();
    await sleep(STALE);
    dbl();
    await toHome();
  });

  await t.test('mic failure: shown, stays in the step, single click retries, only double-click goes back', async () => {
    reset();
    bridge.micOk = false;
    await toVoice(1);
    await sleep(STALE);
    click();
    await until(() => /Could not start the microphone/.test(bridge.body), 'micFailed');
    assert.match(bridge.head, STEP4);
    bridge.micOk = true;
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(30); // let the microphone start settle
    dbl();
    await until(() => STEP4.test(bridge.head), 'idle');
    await sleep(STALE);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('double-click while transcribing cancels: nothing is launched', async () => {
    reset();
    let release;
    api.hold['POST /api/transcribe'] = new Promise((r) => (release = r));
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await onHead(/Transcribing/);
    dbl();
    await until(() => STEP4.test(bridge.head), 'back to idle');
    release();
    await sleep(100);
    assert.equal(posted('POST /api/session').length, 0);
    assert.match(bridge.head, STEP4);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('double-click while the session is being created is ignored; the thread opens afterwards', async () => {
    reset();
    let release;
    api.hold['POST /api/session'] = new Promise((r) => (release = r));
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await onHead(/Launching/);
    dbl();
    click();
    await sleep(100);
    assert.match(bridge.head, /Launching/);
    assert.equal(bridge.shutdown, 0);
    release();
    await onHead(/^codex my-app/);
    assert.equal(posted('POST /api/session').length, 1);
    await toHome();
  });

  await t.test('prompt not delivered: reason is shown but the thread still opens', async () => {
    reset();
    api.session = { handle: 'term_aaaaaaaa-2222', sent: false, reason: 'Agent not ready' };
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await onHead(/^codex my-app/);
    assert.match(bridge.body.replace(/\s+/g, " "), /Launched, but the prompt was not sent \(Agent not ready\)/); // the body is wrapped into display rows
    await toHome();
  });

  await t.test('session creation fails: error shown in the voice step, no exit', async () => {
    reset();
    api.session = { error: 'worktree is gone' };
    await toVoice(1);
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await until(() => /worktree is gone/.test(bridge.body), 'error');
    assert.match(bridge.head, STEP4);
    assert.match(bridge.body, HINT);
    await sleep(STALE);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('no voice on this PC: the session starts at once without a prompt and the thread opens', async () => {
    reset();
    api.voice = false;
    await toVoice0NoVoice();
    await onHead(/^claude my-app/);
    const [s] = posted('POST /api/session');
    assert.deepEqual(JSON.parse(s.body), { workspaceId: 'ws1', agent: 'claude', model: 'default', promptText: '' });
    assert.equal(posted('POST /api/transcribe').length, 0);
    await toHome();
  });

  // ---- "Confirm before sending" (phone checkbox optConfirm) ----
  const CONFIRM = /Click: Send \/ 2x Click: Cancel/;
  const pcm = () => emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
  const homeReady = () => until(() => bridge.list?.[0]?.includes('New session'), 'home');
  // + New Session voice step: record, speak, stop
  async function speakNew() {
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    await sleep(STALE);
    pcm();
    click();
  }
  // thread screen: record, speak, stop (the thread starts recording on the first click)
  async function speakThread() {
    click();
    await onHead(/● Recording/);
    await sleep(30);
    pcm();
    click();
  }

  await t.test('the option exists, is persisted and toggles at runtime', async () => {
    reset();
    assert.ok(els.optConfirm, 'checkbox is wired');
    await setOption('optConfirm', true);
    assert.equal(bridge.store.optConfirm, '1');
    await setOption('optConfirm', false);
    assert.equal(bridge.store.optConfirm, '0');
    await setOption('optConfirm', true);
  });

  await t.test('confirm ON, + New Session: recognized text is shown, nothing is created until one more click', async () => {
    reset();
    await toVoice(1);
    await speakNew();
    await until(() => CONFIRM.test(bridge.head), 'confirm hint');
    assert.equal(bridge.body, 'build the login page');
    click(); // stale / duplicate click right after the confirm screen appeared
    await sleep(60);
    assert.match(bridge.head, CONFIRM);
    assert.equal(posted('POST /api/session').length, 0);
    await sleep(STALE);
    click();
    await onHead(/^codex my-app/);
    assert.equal(posted('POST /api/session').length, 1);
    assert.deepEqual(JSON.parse(posted('POST /api/session')[0].body), { workspaceId: 'ws1', agent: 'codex', model: 'default', promptText: 'build the login page' });
    await toHome();
  });

  await t.test('confirm ON, + New Session: double-click discards the text and returns to the idle voice step (not out of the flow)', async () => {
    reset();
    await toVoice(1);
    await speakNew();
    await until(() => CONFIRM.test(bridge.head), 'confirm hint');
    dbl();
    await until(() => STEP4.test(bridge.head) && HINT.test(bridge.body), 'idle voice step');
    assert.equal(posted('POST /api/session').length, 0);
    assert.equal(bridge.shutdown, 0);
    // the discarded text can not come back: a single click now starts a NEW recording
    await sleep(STALE);
    click();
    await onHead(/● Recording/);
    dbl();
    await until(() => STEP4.test(bridge.head), 'idle');
    await sleep(STALE);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('confirm ON, + New Session: a double-click while transcribing still cancels (nothing shown, nothing sent)', async () => {
    reset();
    let release;
    api.hold['POST /api/transcribe'] = new Promise((r) => (release = r));
    await toVoice(1);
    await speakNew();
    await onHead(/Transcribing/);
    dbl();
    await until(() => STEP4.test(bridge.head), 'idle');
    release();
    await sleep(100);
    assert.match(bridge.head, STEP4);
    assert.doesNotMatch(bridge.head, CONFIRM);
    assert.equal(posted('POST /api/session').length, 0);
    dbl();
    await onHead(/New 2\/4 Agent/);
    await toHome();
  });

  await t.test('confirm ON, thread: the recognized text is shown under the thread; one click sends, double-click discards', async () => {
    reset();
    await homeReady();
    click(1); // the existing session
    await onHead(/^old session/);
    await speakThread();
    await until(() => CONFIRM.test(bridge.head), 'confirm hint');
    assert.match(bridge.body, /hello from thread/);
    assert.match(bridge.body, /▶ build the login page/);
    click(); // stale / duplicate click
    await sleep(60);
    assert.match(bridge.head, CONFIRM);
    assert.equal(posted('POST /api/say').length, 0);
    await sleep(STALE);
    dbl(); // discard
    await until(() => /^old session/.test(bridge.head), 'back to the ready thread');
    assert.doesNotMatch(bridge.body, /build the login page/);
    assert.equal(bridge.list, null, 'still in the thread');
    assert.equal(posted('POST /api/say').length, 0);
    // record again and send this time
    await speakThread();
    await until(() => CONFIRM.test(bridge.head), 'confirm hint');
    await sleep(STALE);
    click();
    await until(() => posted('POST /api/say').length === 1, 'say');
    assert.deepEqual(JSON.parse(posted('POST /api/say')[0].body), { handle: 'term_aaaaaaaa-0000', text: 'build the login page' });
    await until(() => !CONFIRM.test(bridge.head), 'confirm left');
    await toHome();
  });

  await t.test('a stored optMenu=1 (old, removed setting) is ignored: a thread click starts the voice recording, never the reply menu', async () => {
    reset();
    bridge.store.optMenu = '1';
    await homeReady();
    click(1);
    await onHead(/^old session/);
    click();
    await onHead(/● Recording/);
    assert.doesNotMatch(bridge.head, /^Reply/);
    dbl(); // cancel the recording: back to the thread, nothing sent
    await until(() => /^old session/.test(bridge.head), 'thread');
    assert.equal(posted('POST /api/say').length, 0);
    delete bridge.store.optMenu;
    await toHome();
  });

  await t.test('confirm OFF: + New Session starts at once after transcribing (no confirm screen)', async () => {
    reset();
    await setOption('optConfirm', false);
    await toVoice(1);
    await speakNew();
    await onHead(/^codex my-app/);
    assert.equal(posted('POST /api/session').length, 1);
    await toHome();
  });

  await t.test('confirm OFF: thread sends right after transcribing (fast flow)', async () => {
    reset();
    await homeReady();
    click(1);
    await onHead(/^old session/);
    await speakThread();
    await until(() => posted('POST /api/say').length === 1, 'say');
    assert.doesNotMatch(bridge.head, CONFIRM);
    assert.equal(JSON.parse(posted('POST /api/say')[0].body).text, 'build the login page');
    await toHome();
  });

  await t.test('error screens of the flow ignore single clicks (double-click goes back)', async () => {
    reset();
    api.workspacesFail = true;
    await onHead(/^Orca|\d+\/\d+/);
    click(0);
    await until(() => /orca is not running/.test(bridge.body), 'error screen');
    click();
    click();
    await sleep(100);
    assert.match(bridge.body, /orca is not running/);
    assert.match(bridge.body, /Double-click: back/);
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session'), 'home');
  });

  // ---- G2 home list: no Usage / Manage rows (both live on the phone page) ----
  await t.test('home list is "+ New session" followed by the sessions only; row i opens session i-1', async () => {
    reset();
    await toHome();
    assert.equal(bridge.list.length, 2);
    assert.match(bridge.list[0], /New session/);
    assert.match(bridge.list[1], /old session/);
    assert.doesNotMatch(bridge.list.join('|'), /Usage|Manage|◇|⚙/);
    click(1);
    await onHead(/^old session/);
    assert.equal(posted('GET /api/usage').length, 0);
    await toHome();
  });

  await t.test('long-press: on a session row opens its action menu, on "+ New session" does nothing', async () => {
    reset();
    await toHome();
    long(0);
    await sleep(80);
    assert.match(bridge.list[0], /New session/, 'still home');
    long(1);
    await onHead(/^Session: old session \(1\/1\)/);
    assert.match(bridge.list.join('|'), /Delete from G2 \(hide\)/);
    dbl(); // back = home
    await toHome();
    assert.match(bridge.list[0], /New session/);
  });

  // ---- default workspace (phone page -> G2) ----
  const agentStep = () => onHead(/New 2\/4 Agent \(my-app\)/);
  const sawPicker = () => bridge.heads.some((h) => /New 1\/4/.test(h));

  await t.test('default workspace set: the workspace picker is skipped and the agent step opens at once', async () => {
    reset();
    bridge.store.defaultWorkspace = 'ws1';
    await toHome();
    await sleep(850); // clicks right after the previous test's long-press are ignored by the app (quietUntil)
    bridge.heads = [];
    click(0);
    await agentStep();
    assert.equal(sawPicker(), false, 'picker never shown');
    assert.deepEqual(bridge.list, ['○ claude', '○ codex']);
  });

  await t.test('skipped picker: double-click on the agent step goes HOME, not to the workspace picker', async () => {
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
    assert.equal(sawPicker(), false);
  });

  await t.test('skipped picker: back from the model step -> agent step -> home', async () => {
    bridge.heads = [];
    click(0);
    await agentStep();
    click(0); // claude (2 models)
    await onHead(/New 3\/4 Model/);
    dbl();
    await agentStep();
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
    assert.equal(sawPicker(), false);
  });

  await t.test('skipped picker: back from the voice prompt (single-model agent) -> agent step -> home', async () => {
    bridge.heads = [];
    click(0);
    await agentStep();
    click(1); // codex: one model, so the model step is skipped
    await onHead(STEP4);
    dbl(); // idle voice step -> agent step
    await agentStep();
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
    assert.equal(sawPicker(), false);
  });

  await t.test('skipped picker: the voice prompt after a model choice goes back to the model step, then agent, then home', async () => {
    bridge.heads = [];
    click(0);
    await agentStep();
    click(0);
    await onHead(/New 3\/4/);
    click(0);
    await onHead(STEP4);
    dbl();
    await onHead(/New 3\/4 Model/);
    dbl();
    await agentStep();
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
    assert.equal(sawPicker(), false);
  });

  await t.test('skipped picker: the "no agents" screen and a providers error go back to home', async () => {
    api.providerList = [];
    bridge.heads = [];
    click(0);
    await onHead(/^New session/);
    assert.match(bridge.body, /No supported coding CLI/);
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
    api.providerList = null;
    api.providersFail = true;
    click(0);
    await until(() => /providers down/.test(bridge.body), 'providers error');
    assert.match(bridge.body, /Double-click: back/);
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
    assert.equal(sawPicker(), false);
    api.providersFail = false;
  });

  await t.test('skipped picker: the new session is created in the default workspace', async () => {
    reset();
    bridge.store.defaultWorkspace = 'ws1';
    await toHome();
    click(0);
    await agentStep();
    click(1); // codex
    await onHead(STEP4);
    await speakNew();
    await onHead(/^codex my-app/);
    const [s1] = posted('POST /api/session');
    assert.equal(JSON.parse(s1.body).workspaceId, 'ws1');
    await toHome();
  });

  await t.test('no default: the picker is shown as before and double-click on the agent step returns to the picker', async () => {
    reset();
    await toHome();
    click(0);
    await onHead(/New 1\/4 Workspace/);
    assert.deepEqual(bridge.list, ['my-app']);
    click(0);
    await agentStep();
    dbl();
    await onHead(/New 1\/4 Workspace/);
    dbl();
    await until(() => bridge.list?.[0]?.includes('New session') && /^Orca/.test(bridge.head), 'home');
  });

  await t.test('stale default (workspace no longer in Orca): the picker is shown', async () => {
    reset();
    bridge.store.defaultWorkspace = 'deleted-workspace';
    await toHome();
    click(0);
    await onHead(/New 1\/4 Workspace/);
    assert.deepEqual(bridge.list, ['my-app']);
    dbl();
    await toHome();
  });

  await t.test('reading the saved default fails: the picker is shown', async () => {
    reset();
    const real = bridge.getLocalStorage;
    bridge.getLocalStorage = async (k) => {
      if (k === 'defaultWorkspace') throw new Error('storage unavailable');
      return real(k);
    };
    try {
      await toHome();
      click(0);
      await onHead(/New 1\/4 Workspace/);
      dbl();
      await toHome();
    } finally {
      bridge.getLocalStorage = real;
    }
  });

  await t.test('the default is matched by id among several workspaces', async () => {
    reset();
    api.workspaceList = [{ id: 'ws1', name: 'my-app' }, { id: 'ws2', name: 'website' }];
    bridge.store.defaultWorkspace = 'ws2';
    await toHome();
    click(0);
    await onHead(/New 2\/4 Agent \(website\)/);
    dbl();
    await toHome();
    api.workspaceList = null;
  });

  await t.test('thread scrolling: SCROLL_TOP/BOTTOM move the window (no click), polling keeps the reading position, send returns to the bottom', async () => {
    reset();
    const lines = (n) => Array.from({ length: n }, (_, i) => `line ${String(i + 1).padStart(2, '0')}`).join('\n');
    const ends = (n) => bridge.body.split('\n').at(-1) === `line ${n}`;
    const top = () => emit({ textEvent: { eventType: 1 } }); // SCROLL_TOP_EVENT: toward older
    const bottom = () => emit({ textEvent: { eventType: 2 } }); // SCROLL_BOTTOM_EVENT: toward newer
    api.threadText = lines(40);
    await toHome();
    click(1);
    await onHead(/old session/);
    await until(() => ends(40), 'bottom of the thread');
    assert.equal(bridge.body.split('\n').length, 8);
    assert.doesNotMatch(bridge.head, /↑/);

    // scroll up: older rows, header shows rows-above/total; nothing is clicked
    top();
    await onHead(/↑6\/40 Lines/);
    assert.ok(ends(34));
    assert.deepEqual(bridge.audio, []);
    top();
    top();
    await onHead(/↑18\/40 Lines/);
    assert.ok(ends(22));
    // far past the top: clamped at the first 8 rows
    for (let i = 0; i < 10; i++) top();
    await onHead(/↑32\/40 Lines/);
    assert.match(bridge.body, /^line 01/);
    for (let i = 0; i < 4; i++) bottom();
    await onHead(/↑8\/40 Lines/);
    for (let i = 0; i < 3; i++) bottom();
    await until(() => !/↑/.test(bridge.head) && ends(40), 'back at the bottom');
    bottom(); // already at the bottom: stays
    await sleep(30);
    assert.ok(ends(40));
    assert.deepEqual(bridge.audio, []);

    // polling while scrolled up: rows appended at the bottom do not move what is on screen
    top();
    top();
    await onHead(/↑12\/40 Lines/);
    assert.ok(ends(28));
    api.threadText = lines(46);
    await until(() => /↑18\/46 Lines/.test(bridge.head), 'anchored after new rows', 6000);
    assert.ok(ends(28));
    // scrolled to the bottom: pinned to the newest rows
    for (let i = 0; i < 4; i++) bottom();
    await until(() => !/↑/.test(bridge.head) && ends(46), 'bottom after scrolling down');
    api.threadText = lines(50);
    await until(() => ends(50), 'pinned to the bottom while polling', 6000);
    assert.doesNotMatch(bridge.head, /↑/);

    // a status keeps showing while scrolled up; sending a prompt returns to the bottom
    top();
    await onHead(/↑6\/50 Lines/);
    click(); // voice: start recording
    await onHead(/● Recording.*↑6\/50 Lines/);
    emit({ audioEvent: { audioPcm: new Uint8Array(3200) } });
    click();
    await until(() => /▶ build the login page$/.test(bridge.body) && !/↑/.test(bridge.head), 'send resets the scroll position');
    assert.equal(posted('POST /api/say').length, 1);
    await toHome();
  });

  async function toVoice0NoVoice() {
    await onHead(/^Orca|\d+\/\d+/);
    click(0);
    await onHead(/New 1\/4/);
    click(0);
    await onHead(/New 2\/4/);
    click(0);
    await onHead(/New 3\/4/);
    click(0);
  }
});
