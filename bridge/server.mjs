// Even Hub アプリ(グラス)と orca CLI をつなぐ中継サーバ。
// アプリの静的ファイルも同じオリジンで配る。待ち受けは Tailscale(100.64.0.0/10)とループバックだけ。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { extname, join, resolve, sep } from 'node:path';
import * as o from './orca.mjs';
import * as hidden from './hidden.mjs';
import * as order from './order.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildProviders, createModelCatalog, detectCli, isSafeId, sessionCommand, validateAgents } from './providers.mjs';
import * as secrets from './secrets.mjs';
import { transcribe, voiceStatus, VoiceUnavailable } from './whisper.mjs';
import { dirOf, whichAll, cliDirs } from './platform.mjs';
import { tailscaleIPv4, isTailscaleV4, connectionInfo } from './tailscale.mjs';

const here = dirOf(import.meta.url);
const DIST = resolve(here, '../app/dist');
const PORT = Number(process.env.PORT || 8787);
// 待ち受け先: 既定は Tailscale の IPv4 とループバック(tailscale serve 用)。0.0.0.0 にはしない。
// HOST=a,b,c で明示的に上書きできる
const TS_IP = tailscaleIPv4();
const HOSTS = process.env.HOST ? process.env.HOST.split(',').map((h) => h.trim()).filter(Boolean) : ['127.0.0.1', ...(TS_IP ? [TS_IP] : [])];

// 接続元は Tailscale かループバックだけ許可する(トークンに加えた二重の防御)
function allowedPeer(addr = '') {
  const a = addr.replace(/^::ffff:/, '');
  return a === '127.0.0.1' || a === '::1' || isTailscaleV4(a) || /^fd7a:115c:a1e0:/i.test(a);
}

// 認証失敗が続く接続元は一時的に締め出す(トークン総当たり対策)
const failures = new Map();
const tooMany = (ip) => (failures.get(ip)?.filter((t) => Date.now() - t < 60_000).length ?? 0) >= 20;
const noteFailure = (ip) => failures.set(ip, [...(failures.get(ip) || []).filter((t) => Date.now() - t < 60_000), Date.now()]);
// config.json(共有の既定値)に config.local.json(各自の環境・git 管理外)を上書きする
const config = JSON.parse(readFileSync(join(here, 'config.json'), 'utf8'));
const localFile = join(here, 'config.local.json');
if (existsSync(localFile)) Object.assign(config, JSON.parse(readFileSync(localFile, 'utf8')));

validateAgents(config.agents);

// Which agent CLIs are really installed on this PC (PATH + the usual per-user install dirs; launcher stubs are ignored)
const detect = (agent) => detectCli(agent, (cmd) => whichAll(cmd, cliDirs()));
// Live model lists of this PC (never a static list): `orca agent models` for the Orca-managed agents, the CLI's own
// list command (e.g. `agy models`) otherwise; nothing found -> only "default". 5 min cache, refreshed in the background.
const runCli = promisify(execFile);
const catalog = createModelCatalog({
  run: (file, args, o) => runCli(file, args, { ...o, windowsHide: true, maxBuffer: 1024 * 1024 }),
  orcaModels: () => o.orca(['agent', 'models'], { timeoutMs: 20_000 }),
});

const TOKEN = process.env.EHO_TOKEN || secrets.token();

function authorized(req) {
  const got = Buffer.from(req.headers.authorization?.replace(/^Bearer /, '') || '');
  const want = Buffer.from(TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
}


// User-facing strings keyed by the app's ?lang= (the app sends the OS language: en ja ko zh es fr de; anything else -> en)
const L = {
  ja: {
    unavailable: '使用不可', weekLimit: '週上限 ({0})', sessionLimit: '5h上限 ({0})',
    week: '週', noMenu: '選択肢が出ていません',
    dialog: '確認ダイアログ表示中', notReady: 'エージェントの準備が終わりません',
    noBinary: '音声入力は使えません(この PC に whisper-cli がありません)',
    noModel: '音声入力は使えません(whisper のモデルがありません)',
  },
  en: {
    unavailable: 'unavailable', weekLimit: 'weekly limit ({0})', sessionLimit: '5h limit ({0})',
    week: 'week', noMenu: 'No choice menu on screen',
    dialog: 'a confirmation dialog is open', notReady: 'the agent did not become ready',
    noBinary: 'Voice input is unavailable (whisper-cli is not installed on this PC)',
    noModel: 'Voice input is unavailable (whisper model file not found)',
  },
  ko: {
    unavailable: '사용 불가', weekLimit: '주간 한도 ({0})', sessionLimit: '5시간 한도 ({0})',
    week: '주', noMenu: '선택지가 표시되어 있지 않습니다',
    dialog: '확인 대화상자가 열려 있습니다', notReady: '에이전트 준비가 끝나지 않습니다',
    noBinary: '음성 입력을 사용할 수 없습니다 (이 PC에 whisper-cli가 없습니다)',
    noModel: '음성 입력을 사용할 수 없습니다 (whisper 모델 파일이 없습니다)',
  },
  zh: {
    unavailable: '不可用', weekLimit: '每周额度已用完 ({0})', sessionLimit: '5小时额度已用完 ({0})',
    week: '周', noMenu: '屏幕上没有选项菜单',
    dialog: '确认对话框已打开', notReady: '智能体尚未就绪',
    noBinary: '语音输入不可用(此电脑未安装 whisper-cli)',
    noModel: '语音输入不可用(找不到 whisper 模型文件)',
  },
  es: {
    unavailable: 'no disponible', weekLimit: 'límite semanal ({0})', sessionLimit: 'límite de 5 h ({0})',
    week: 'sem.', noMenu: 'No hay un menú de opciones en pantalla',
    dialog: 'hay un cuadro de confirmación abierto', notReady: 'el agente no llegó a estar listo',
    noBinary: 'La entrada de voz no está disponible (whisper-cli no está instalado en este PC)',
    noModel: 'La entrada de voz no está disponible (no se encuentra el modelo de whisper)',
  },
  fr: {
    unavailable: 'indisponible', weekLimit: 'limite hebdomadaire ({0})', sessionLimit: 'limite de 5 h ({0})',
    week: 'sem.', noMenu: 'Aucun menu de choix à l\'écran',
    dialog: 'une boîte de confirmation est ouverte', notReady: 'l\'agent n\'est pas devenu prêt',
    noBinary: 'La saisie vocale est indisponible (whisper-cli n\'est pas installé sur ce PC)',
    noModel: 'La saisie vocale est indisponible (fichier de modèle whisper introuvable)',
  },
  de: {
    unavailable: 'nicht verfügbar', weekLimit: 'Wochenlimit ({0})', sessionLimit: '5-h-Limit ({0})',
    week: 'Woche', noMenu: 'Kein Auswahlmenü auf dem Bildschirm',
    dialog: 'ein Bestätigungsdialog ist geöffnet', notReady: 'der Agent wurde nicht bereit',
    noBinary: 'Spracheingabe nicht verfügbar (whisper-cli ist auf diesem PC nicht installiert)',
    noModel: 'Spracheingabe nicht verfügbar (whisper-Modelldatei nicht gefunden)',
  },
};
const langOf = (q) => (Object.hasOwn(L, q.get('lang')) ? q.get('lang') : 'en');
const msg = (lang, key, ...a) => L[lang][key].replace(/\{(\d)\}/g, (_, i) => a[i]);
// config の文言は文字列か { en, ja, ko, zh, es, fr, de }(無い言語は en)
const pick = (v, lang) => (typeof v === 'string' ? v : v[lang] || v.en || v.ja);

function limitSummary(rl, lang) {
  // No usage meter (e.g. Antigravity, Copilot, Gemini, Cursor): nothing worth showing, the agent can still be started
  if (!rl) return { ok: true, note: '' };
  // 'unavailable' only means Orca has no usage meter for this provider (e.g. Antigravity, Copilot); it can still be started
  if (rl.status === 'unavailable') return { ok: true, note: '' };
  const s = rl.session?.usedPercent;
  const w = rl.weekly?.usedPercent;
  if (w >= 100) return { ok: false, note: msg(lang, 'weekLimit', rl.weekly.resetDescription) };
  if (s >= 100) return { ok: false, note: msg(lang, 'sessionLimit', rl.session.resetDescription) };
  const parts = [s != null && `5h ${s}%`, w != null && `${msg(lang, 'week')} ${w}%`].filter(Boolean);
  return { ok: true, note: parts.join(' ') };
}

async function providers(q) {
  const lang = langOf(q);
  const limits = await o.usage().catch(() => ({}));
  return buildProviders(config.agents, {
    limits,
    detect,
    models: async (a, found) => (await catalog.models(a, found.path, { waitMs: 1500 })).models,
    summarize: (rl) => limitSummary(rl, lang),
  });
}

const MAX_AUDIO = 16000 * 2 * 90; // 90秒分

async function raw(req, max) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > max) throw new Error('too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function body(req) {
  if (req.headers['content-type'] === 'application/octet-stream') return raw(req, MAX_AUDIO);
  const s = (await raw(req, 64 * 1024)).toString('utf8');
  return s ? JSON.parse(s) : {};
}

let creating = false;

const routes = {
  // Active sessions in the user's custom order (new/unordered ones follow in default order).
  // ?includeHidden=1 (Manage sessions): the same list flagged hidden:false, followed by hidden ones (hidden:true).
  'GET /api/threads': async (q) => {
    const all = await o.listThreads();
    const active = order.applyOrder(hidden.withoutHidden(all));
    return q.get('includeHidden') === '1'
      ? [...active.map((t) => ({ ...t, hidden: false })), ...hidden.hiddenThreads(all)]
      : active;
  },
  // Custom order (persisted in bridge/order.json). move = one step in the list the user currently sees.
  'GET /api/order': () => ({ order: order.loadOrder() }),
  'POST /api/move': async (_q, b) => order.move(order.applyOrder(hidden.withoutHidden(await o.listThreads())), b.handle, b.direction),
  'POST /api/order': (_q, b) => {
    if (!Array.isArray(b.handles)) throw Object.assign(new Error('bad order'), { status: 400 });
    return order.setOrder(b.handles);
  },
  'POST /api/order-reset': () => order.resetOrder(),
  // Hide / unhide sessions on G2 (local list only; Orca sessions are untouched)
  'GET /api/hidden': () => hidden.listHidden(),
  'POST /api/hide': (_q, b) => hidden.hide(b.handle, b.title),
  'POST /api/unhide': (_q, b) => hidden.unhide(b.handle),
  'POST /api/unhide-all': () => hidden.unhideAll(),
  // Real close: only for terminals (Orca has no delete/close for chats). This stops the agent running in it.
  'POST /api/close': async (_q, b) => {
    await o.closeTerminal(b.handle);
    hidden.unhide(b.handle);
    order.forget(b.handle);
    return { closed: true };
  },
  'GET /api/thread': (q) => o.readThread(q.get('handle')).then((text) => ({ text })),
  'GET /api/replies': (q) => config.replies.map((r) => pick(r.label, langOf(q))),
  'POST /api/reply': async (q, b) => {
    const lang = langOf(q);
    const r = config.replies[b.index];
    if (!r) throw new Error('unknown reply');
    const text = pick(r.text, lang);
    // Enter なしの数字は選択肢用。選択肢が無い時に送ると入力欄に数字が残り次の返信に混ざる
    if (!r.enter && /^\d+$/.test(text) && !(await o.hasNumberedMenu(b.handle))) {
      throw new Error(msg(lang, 'noMenu'));
    }
    await o.sendToThread(b.handle, text, r.enter);
    return { sent: pick(r.label, lang) };
  },
  // 音声入力: 文字起こしと、確認後の自由文送信
  // whisper-cli / モデルが無い PC では 503 と分かりやすい文言を返す(ブリッジの他の機能には影響しない)
  'GET /api/capabilities': (q) => {
    const v = voiceStatus();
    return { voice: v.ok, voiceReason: v.ok ? null : msg(langOf(q), v.reason) };
  },
  'POST /api/transcribe': async (q, pcm) => {
    const lang = langOf(q);
    try {
      return { text: pcm.length ? await transcribe(pcm, lang, config.stt || {}) : '' };
    } catch (e) {
      if (e instanceof VoiceUnavailable) throw Object.assign(new Error(msg(lang, e.reason)), { status: 503 });
      throw e;
    }
  },
  'POST /api/say': async (_q, b) => {
    const text = String(b.text || '').trim();
    if (!text || text.length > 2000) throw new Error('bad text');
    await o.sendToThread(b.handle, text, true);
    return { sent: text };
  },
  'GET /api/usage': () => o.usage(),
  'GET /api/providers': providers,
  // Orca のフォルダ(非git)は CLI で名前を引けないため config で明示する
  // (`orca repo add --kind folder` で登録したフォルダは worktree list にも `<repoId>::<path>` として出るので、ここにも並ぶ)
  'GET /api/workspaces': async () => [...(config.workspaces || []), ...(await o.listWorkspaces())],
  // Projects registered in Orca, for the phone's "Create workspace" form
  'GET /api/repos': () => o.listRepos(),
  // Create a workspace from the phone: { mode: 'worktree', repoId, name } (new git worktree, setup hooks skipped) or
  // { mode: 'folder', path, kind } (register an existing directory). One at a time.
  'POST /api/workspaces/create': async (_q, b) => {
    if (b?.mode !== 'worktree' && b?.mode !== 'folder') throw Object.assign(new Error('bad request: mode must be worktree or folder'), { status: 400 });
    if (creating) throw Object.assign(new Error('another workspace is being created'), { status: 409 });
    creating = true;
    try {
      return b.mode === 'worktree' ? await o.createWorktree(b) : await o.addFolder(b);
    } finally {
      creating = false;
    }
  },
  'GET /api/prompts': (q) => config.prompts.map((p) => pick(p.label, langOf(q))),
  'POST /api/session': async (q, b) => {
    const lang = langOf(q);
    const bad = (m) => Object.assign(new Error(`bad session request: ${m}`), { status: 400 });
    const agent = config.agents.find((a) => a.id === b.agent);
    if (!agent) throw bad(`unknown agent "${String(b.agent).slice(0, 40)}"`);
    // First prompt: promptText = free text (the G2 voice step; sanitized + length-limited, passed as one argv entry, never via a shell),
    // or prompt = index into config.prompts (kept for compatibility; 0 = none); both omitted = no prompt. Validated before anything is launched.
    if (b.prompt != null && b.promptText != null) throw bad('send either prompt or promptText, not both');
    const preset = b.prompt == null ? null : config.prompts[b.prompt];
    if (b.prompt != null && (!Number.isInteger(b.prompt) || !preset)) throw bad(`unknown prompt index ${String(b.prompt).slice(0, 20)}`);
    const promptText = o.cleanPromptText(b.promptText);
    const found = detect(agent);
    if (!found) throw bad(`${agent.id} is not installed on this PC`);
    if (typeof b.workspaceId !== 'string' || !b.workspaceId) throw bad('missing workspace');
    // Accept "default" or any model discovered on this PC. An id that is not cached yet triggers one live re-probe
    // (rate-limited) before it is rejected; the id is also validated as shell-safe in sessionCommand.
    if (typeof b.model === 'string' && isSafeId(b.model)) await catalog.ensure(agent, found.path, b.model);
    const command = sessionCommand({ ...agent, command: found.command }, b.model, catalog.known(agent));
    // Agents Orca can launch itself go through `orca agent launch` (follows the user's Chat | CLI choice, shows up in Orca's session list);
    // the rest (e.g. gemini, cursor) get a visible terminal running their CLI
    const orcaId = agent.orcaAgent || agent.id;
    const r = await o.startSession({
      workspaceId: b.workspaceId,
      command,
      model: b.model,
      orcaAgent: (await o.canLaunch(orcaId)) ? orcaId : undefined,
      prompt: promptText ?? (preset ? pick(preset.text, lang) : ''),
    });
    return r.reason ? { ...r, reason: msg(lang, r.reason) } : r;
  },
};

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const handler = async (req, res) => {
  const peer = req.socket.remoteAddress || '';
  if (!allowedPeer(peer)) return send(res, 403, { error: 'forbidden (tailnet only)' });
  const url = new URL(req.url, 'http://x');
  // アプリを別オリジン(固定の置き場所)から開いても呼べるようにする。認証は Bearer なので Cookie は使わない
  res.setHeader('access-control-allow-origin', '*');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '600',
    });
    return res.end();
  }
  try {
    // 死活確認用(アプリの接続先判定でも使う)。情報は何も返さない
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) {
      if (tooMany(peer)) return send(res, 429, { error: 'too many failed attempts' });
      if (!authorized(req)) {
        noteFailure(peer);
        return send(res, 401, { error: 'unauthorized' });
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return send(res, 404, { error: 'not found' });
      return send(res, 200, await route(url.searchParams, req.method === 'POST' ? await body(req) : {}));
    }
    const file = resolve(DIST, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (file !== DIST && !file.startsWith(DIST + sep)) return send(res, 403, { error: 'forbidden' });
    const data = await readFile(file).catch(() => null);
    if (!data) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    // 利用者側の誤り(4xx)はスタックを出さず1行だけ記録する
    if (e.status >= 400 && e.status < 500) console.error(`${req.method} ${url.pathname}: ${e.message} (${e.status})`);
    else console.error(e);
    send(res, e.status || 500, { error: String(e.message || e) });
  }
};

const info = connectionInfo(PORT);
let listening = 0;
for (const host of HOSTS) {
  const srv = createServer(handler);
  srv.on('error', (e) => {
    console.error(`listen failed on ${host}:${PORT}: ${e.message}`);
    process.exit(1);
  });
  srv.listen(PORT, host, () => {
    listening++;
    console.log(`even-orca bridge listening on http://${host}:${PORT}/`);
    if (listening === HOSTS.length) {
      if (!TS_IP && !process.env.HOST) console.warn('WARNING: Tailscale IPv4 not found; listening on loopback only. Start Tailscale, or set EHO_TAILSCALE_IP.');
      if (info.https) console.log(`tailscale serve URL: ${info.https}`);
      const v = voiceStatus();
      console.log(v.ok ? 'voice: whisper ready' : `voice: disabled (${v.reason}) - everything else works`);
      console.log('pair with: npm run pair');
      // Probe this PC's CLIs and live model lists in the background so the first + New Session is instant
      for (const a of config.agents) {
        const f = detect(a);
        if (f) catalog.refresh(a, f.path);
      }
    }
  });
}

function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
