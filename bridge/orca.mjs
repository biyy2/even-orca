// orca CLI の薄いラッパー。全て `--json` で呼び、result を返す。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { findOrca } from './platform.mjs';

let run = promisify(execFile);
// テスト用: orca CLI の呼び出しを差し替える(実際の Orca セッションに触れずに送信処理を検証する)
export function setExec(fn) {
  run = fn;
}
const ORCA = findOrca();

export async function orca(args, { timeoutMs = 15000 } = {}) {
  const { stdout } = await run(ORCA, [...args, '--json'], {
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    // The bridge runs hidden; without this every orca.exe child gets its own console window (a flash on each poll) on Windows
    windowsHide: true,
  });
  const out = JSON.parse(stdout);
  if (!out.ok) throw new Error(out.error?.message || JSON.stringify(out.error || out));
  return out.result;
}

// Claude Code はタイトル先頭に状態記号を付ける: ✳ = 入力待ち、◐◓◑◒ 等 = 作業中
function stateFromTitle(title) {
  if (!title) return 'unknown';
  if (title.startsWith('✳')) return 'idle';
  if (/^[◐◓◑◒⠁-⣿]/u.test(title)) return 'busy';
  return 'unknown';
}

const CHAT = 'chat:';
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isChat = (handle) => typeof handle === 'string' && handle.startsWith(CHAT);

// 外から来たハンドルの表記ゆれを直す。Windows の CRLF 出力や手作業のコピーで、末尾の改行・空白、
// 前後の引用符/山括弧、二重の URL エンコード(chat%3A…)、大文字の CHAT: が混ざることがある。
// 直せるのは見た目の揺れだけで、中身の検証は chatId() が厳密に行う。
export function normalizeHandle(handle) {
  let h = String(handle ?? '').trim().replace(/^["'<`]+|["'>`]+$/g, '').trim();
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(h); i++) {
    try {
      h = decodeURIComponent(h).replace(/^["'<`]+|["'>`]+$/g, '').trim();
    } catch {
      break; // デコードできないものはそのまま(後段の検証で弾かれる)
    }
  }
  return /^chat:/i.test(h) ? CHAT + h.slice(CHAT.length) : h;
}

// チャットのハンドルは "chat:<orca_session_id>"。CLI に渡す前に形式を検証する(引数への混入防止)
export function chatId(handle) {
  const id = String(handle || '').slice(CHAT.length);
  if (!isChat(handle) || !SESSION_ID.test(id)) throw Object.assign(new Error('bad chat handle'), { status: 400 });
  return `orca_session_id:${id}`;
}

// Validates a handle that came from the app (chat or terminal) and returns it in canonical form.
const TERMINAL = /^term_[0-9a-f-]{8,64}$/i;
export function checkHandle(handle) {
  const h = normalizeHandle(handle);
  if (isChat(h)) {
    chatId(h);
    return h;
  }
  if (!TERMINAL.test(h)) throw Object.assign(new Error('bad handle'), { status: 400 });
  return h;
}

// Orca has no command to delete or archive a chat. It can close a terminal (this stops the agent in it).
export async function closeTerminal(handle) {
  const h = checkHandle(handle);
  if (isChat(h)) throw Object.assign(new Error('chats cannot be closed via the Orca CLI; hide them instead'), { status: 400 });
  agentCache.delete(h);
  return orca(['terminal', 'close', '--terminal', h]);
}

// Orca の agent state: working = 作業中 / done・waiting・blocked = 人の入力待ち
export function chatState(state) {
  if (state === 'working') return 'busy';
  if (state === 'done' || state === 'waiting' || state === 'blocked') return 'idle';
  return 'unknown';
}

async function listTerminals() {
  const { terminals } = await orca(['terminal', 'list']);
  return terminals
    .filter((t) => t.connected && !t.orphaned && t.agentIdentity)
    .map((t) => ({
      handle: t.handle,
      kind: 'terminal',
      title: (t.title || 'Untitled').replace(/^[✳◐◓◑◒⠁-⣿]\s*/u, ''),
      agent: t.agentIdentity,
      state: stateFromTitle(t.title),
      lastOutputAt: t.lastOutputAt,
    }));
}

// `orca agent list` はチャットとターミナルの両方を返す。ターミナルは terminal list の方が正確なのでチャットだけ使う
async function listChats() {
  const { agents } = await orca(['agent', 'list']);
  return agents
    .filter((a) => a.kind === 'chat' && SESSION_ID.test(a.orcaSessionId || ''))
    .map((a) => ({
      handle: CHAT + a.orcaSessionId,
      kind: 'chat',
      title: (a.title || 'Untitled').trim(),
      agent: a.agent || 'agent',
      state: chatState(a.state),
      lastOutputAt: a.updatedAt,
    }));
}

// チャットとターミナルを新しい順に並べて返す。片方の取得に失敗しても、もう片方は返す
export async function listThreads() {
  const [t, c] = await Promise.allSettled([listTerminals(), listChats()]);
  if (t.status === 'rejected' && c.status === 'rejected') throw t.reason;
  return [...(t.value || []), ...(c.value || [])].sort((x, y) => (y.lastOutputAt || 0) - (x.lastOutputAt || 0));
}

// エージェントの本文ではない UI の定型表示(アンケート・Tips・更新通知)。グラスの狭い画面を占有するので落とす
const NOISE = [
  /^⏺ Can Anthropic look at your session transcript/,
  /^Learn more: https:\/\/code\.claude\.com\/docs\//,
  /^y: Yes\s+n: No/,
  /^⏺? ?How is Claude doing this session\?/,
  /^1: Bad\s+2: Fine\s+3: Good/,
  /^Tip: /,
  /Update installed · Restart to update$/,
  /^\(disable recaps in \/config\)$/,
  /^\(ctrl\+b to run in background\)$/,
];

// TUI の区切り線(──── など)。罫線文字だけの行と、-_= の長い連続。会話の本文ではないので全エージェントで落とす
const RULE = /^\s*(?:[─━═╌╍┄┅┈┉]{3,}|[-_=~]{10,})\s*$/;
export const isRule = (l) => RULE.test(l);

// 画面末尾の入力欄(──── ❯ ──── とステータス行)を落とす。罫線が2本以上ある時、後ろから2本目の手前で切る
function dropInputBox(lines) {
  const seps = lines.flatMap((l, i) => (/^\s*─{10,}\s*$/.test(l) ? [i] : []));
  return seps.length >= 2 ? lines.slice(0, seps[seps.length - 2]) : lines;
}

// 画面末尾の入力欄(──── ❯ ──── とステータス行)と、途中の区切り線を落とし、本文だけ残す
export function cleanScreen(lines) {
  const body = dropInputBox(lines).map((l) => l.trimEnd());
  // 折り返し幅は区切り線も含めて決める(区切り線を先に除くと幅が狭まり、本文を誤ってつなげてしまう)
  const width = Math.max(0, ...body.map(cols));
  // 区切り線は空行にする: unwrap で隣の行とつながらず、前後の発言も分かれたままになる
  return unwrap(body.map((l) => (isRule(l) ? '' : l)), width)
    .map((l) => l.trim())
    .filter((l) => !NOISE.some((re) => re.test(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 全角は2桁として数える
const cols = (s) => [...s].reduce((n, c) => n + (/[ᄀ-￿]/.test(c) ? 2 : 1), 0);

// 端末幅で折り返された行をつなぎ直す(グラスは自前で折り返すため)
function unwrap(lines, width = Math.max(0, ...lines.map(cols))) {
  const out = [];
  let prevFull = false;
  for (const l of lines) {
    // 箇条書き・番号付き・引用の行頭は新しい行(幅いっぱいの行の次でもつなげない)
    if (prevFull && l.trim() && !/^\s*(?:[•·▶>*-]|\d+[.)])\s/.test(l)) out[out.length - 1] += l.trim();
    else out.push(l);
    prevFull = cols(l) >= width - 4;
  }
  return out;
}

// Claude Code の画面から回答の文章だけを残す。行頭の記号で種類を見分け、続く字下げ行は同じ種類として扱う
//   ⏺ 文章 = 回答 / ⏺ Tool(…) = ツール実行 / ⎿ = ツール出力 / ✻ ∴ など = 思考・作業中 / ❯ = 利用者の入力
// ツール名は「Bash(」「Web Search(」のような語+括弧、MCP は「server - tool (MCP)(」
const TOOL_CALL =
  /^⏺ (?:[A-Z][A-Za-z]*(?: [A-Z][A-Za-z]*)?\(|[\w.-]+ - [\w .-]+ \(MCP\)|Update Todos\b|Agent ".*" (?:finished|launched|failed|stopped))/;
// 折りたたまれたツールの要約行(例: "Called claude-in-chrome 2 times, ran 1 shell command")
const TOOL_SUMMARY =
  /^\s{2}(?:(?:Called [\w.-]+(?: \d+ times)?|[Rr]an \d+ (?:shell |bash )?commands?|[Rr]ead \d+ files?|[Ss]earched for \d+ patterns?|[Ll]isted \d+ (?:directories|directory|paths?)|[Ee]dited \d+ files?|[Ww]rote \d+ files?|[Ff]etched \d+ (?:urls?|pages?))(?:, |$))+$/;
const STATUS = /^[✻✢✳✶✽∴·*◐◓◑◒] /;

export function answersOnly(lines) {
  const out = [];
  let keep = false;
  let head = -1; // 今の回答ブロックの先頭行の位置
  for (const l of lines) {
    if (/^\s*─{10,}\s*$/.test(l)) break; // 入力欄から下は画面の枠
    if (l.startsWith('⏺ ')) {
      keep = !TOOL_CALL.test(l);
      if (keep) {
        out.push('', l.slice(2));
        head = out.length - 1;
      }
    } else if (/^\s*⎿/.test(l)) {
      // ツール実行は「説明1行 + ⎿ 出力」。説明は ⏺ 行(実行中の表示)か字下げ行のどちらかで、回答ではない
      if (keep && out.length - 1 === head) out.splice(head - 1, 2);
      else if (keep && out[out.length - 1]?.trim()) out.pop();
      keep = false;
    } else if (STATUS.test(l) || l.startsWith('❯') || TOOL_SUMMARY.test(l)) {
      keep = false;
    } else if (keep) {
      out.push(l);
    }
  }
  return out;
}

// Codex の画面: • 文章 = 回答 / • Ran … など = ツール・お知らせ / └ = 出力 / › = 入力(最後の › 行は入力欄) / ⚠ ■ = 警告・エラー
const CODEX_EVENT =
  /^• (?:Ran|Explored|Edited|Added|Deleted|Updated Plan|Called|Searched|Read|Listed|Waited|Worked|Working|Model changed|You have|Context|Compact)/;

export function codexAnswersOnly(lines) {
  // Orca の画面幅や TUI の再描画によって入力欄に左余白が付くことがある。
  // `›` 以降は入力欄とモデル/ショートカット等のステータスなのでまとめて除外する。
  const last = lines.map((l) => /^›(?:\s|$)/.test(l.trimStart())).lastIndexOf(true);
  const body = last >= 0 ? lines.slice(0, last) : lines;
  const out = [];
  let keep = false;
  for (const l of body) {
    const line = l.trimStart();
    if (line.startsWith('• ')) {
      keep = !CODEX_EVENT.test(line);
      if (keep) out.push('', line.slice(2));
    } else if (/^(?:└|[›⚠■>])/.test(line) || /^(\+ Show details|↓ Back to bottom)/.test(line)) {
      keep = false;
    } else if (keep) {
      out.push(l);
    }
  }
  return out;
}

// Antigravity (agy) の画面: "> 入力" = 利用者の発言 / 字下げした行 = 回答 / 行頭の ○ ● ▸ = 思考・ツール実行の表示 /
// 末尾の ──── > ──── と "? for shortcuts … auto · モデル名" = 入力欄とステータス
const AGY_CHROME = /^(?:[○●◯◦▸▹▪◐◓◑◒✻✢✳✶✽∴⠁-⣿⎿└]|\?\s+for shortcuts|(?:esc|ctrl\+\w) to \w)/u;

export function antigravityAnswersOnly(lines) {
  const out = [];
  for (const raw of dropInputBox(lines)) {
    const l = raw.trimEnd();
    if (isRule(l) || AGY_CHROME.test(l)) continue;
    if (/^>(?:\s|$)/.test(l)) {
      // 利用者の発言は "> 本文" のまま残す(前後は空行で区切る)。中身が空の ">" は入力欄なので捨てる
      if (l.slice(1).trim()) out.push('', `> ${l.slice(1).trim()}`, '');
      continue;
    }
    out.push(l);
  }
  return out;
}

// スレッドのエージェント種別(terminal show の agentIdentity)。変わらないので覚えておく
const agentCache = new Map();
async function agentOf(handle) {
  if (!agentCache.has(handle)) {
    const r = await orca(['terminal', 'show', '--terminal', handle]).catch(() => null);
    agentCache.set(handle, r?.terminal?.agentIdentity ?? null);
  }
  return agentCache.get(handle);
}

// グラスは素のテキストなので、Markdown の装飾を落とす
export function plainText(md) {
  return String(md || '')
    .replace(/```[^\n]*\n?/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '・')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const clip = (s, n) => (s.length > n ? '…' + s.slice(s.length - n) : s);

// チャットの履歴(orca agent read の entries)から、直近の会話を読みやすく整える。
// ツール実行の記録は落とし、利用者の発言は "> " を付ける。新しい返答から順に文字数の予算を使い、
// 予算を超える分は古い側から落として先頭に "…" を付ける(履歴の途中を欠けさせない)。最新の返答は予算に収まる限り全文残す
export function formatChat(result, { messages = 30, budget = 16000 } = {}) {
  const msgs = (result?.entries || []).filter((e) => e.kind === 'message' && e.text?.trim() && e.role !== 'system');
  const recent = msgs.slice(-messages);
  const parts = [];
  let left = budget;
  let cut = false;
  for (let i = recent.length - 1; i >= 0; i--) {
    const mark = recent[i].role === 'user' ? '> ' : '';
    const full = plainText(recent[i].text);
    const room = left - mark.length - (parts.length ? 2 : 0); // 2 = the "\n\n" between messages
    if (full.length > room) {
      // does not fit: keep its tail (if there is useful room) and drop everything older
      if (room > 20) parts.unshift(mark + clip(full, room));
      cut = true;
      break;
    }
    parts.unshift(mark + full);
    left = room - full.length;
  }
  if (cut && !parts[0]?.replace(/^> /, '').startsWith('…')) parts.unshift('…');
  if (result?.state === 'working') parts.push('…');
  return parts.join('\n\n');
}

export async function readChat(handle) {
  return formatChat(await orca(['agent', 'read', chatId(normalizeHandle(handle)), '--limit', '100']));
}

const SCREEN_READERS = { claude: answersOnly, codex: codexAnswersOnly, antigravity: antigravityAnswersOnly };

export async function readThread(handle) {
  handle = normalizeHandle(handle);
  if (isChat(handle)) return readChat(handle);
  const { terminal } = await orca(['terminal', 'read', '--terminal', handle, '--screen']);
  const lines = terminal.tail || [];
  const agent = await agentOf(handle);
  const pick = Object.hasOwn(SCREEN_READERS, agent) ? SCREEN_READERS[agent] : null;
  const answer = pick && cleanScreen(pick(lines));
  return answer || cleanScreen(lines);
}

// 番号付きの選択肢(❯ 1. Yes / 2. … )が画面に出ているか
export async function hasNumberedMenu(handle) {
  handle = normalizeHandle(handle);
  if (isChat(handle)) return false; // チャットに画面上の選択肢は無い
  const { terminal } = await orca(['terminal', 'read', '--terminal', handle, '--screen']);
  const tail = (terminal.tail || []).slice(-25);
  // 返答中の箇条書き「1. 2.」と区別するため、選択中の印 ❯ が付いた番号行を必須にする
  // 選択中の印は Claude Code が ❯、Codex が ›
  const selected = tail.some((l) => /^\s*[❯›]\s*\d+\.\s/.test(l));
  return selected && tail.filter((l) => /^\s*([❯›]\s*)?\d+\.\s/.test(l)).length >= 2;
}

// チャットへの送信。--text= の形で渡し、「-」で始まる文章が別の引数と解釈されないようにする。
// Orca が相手の状態(作業中なら順番待ち)を管理するので、Enter や画面確認は不要
export async function sendToChat(handle, text) {
  return orca(['agent', 'send', '--id', chatId(normalizeHandle(handle)), `--text=${text}`]);
}

export async function sendToThread(handle, text, enter) {
  handle = normalizeHandle(handle);
  if (isChat(handle)) return sendToChat(handle, text);
  // --text=<値> の形で渡す。'--text', text だと「-」で始まる文章が別のフラグと解釈される(orca CLI で確認済み)
  const args = ['terminal', 'send', '--terminal', handle, `--text=${text}`];
  if (enter) args.push('--enter');
  return orca(args);
}

export async function usage() {
  const { rateLimits } = await orca(['account', 'list']);
  return rateLimits;
}

// A workspace row as the app sees it: id (used with `--worktree id:<id>`) + a readable name
const toWorkspace = (w) => ({
  id: w.id,
  name: w.path.split(/[\\\/]/).filter(Boolean).pop() + (w.isMainWorktree ? '' : `:${w.displayName}`),
});

export async function listWorkspaces() {
  const { worktrees } = await orca(['worktree', 'list']);
  return worktrees.filter((w) => !w.isArchived).map(toWorkspace);
}

// ---- Workspace creation (phone webview) ----
// Projects registered in Orca (`orca repo list`). kind: 'git' | 'folder' (a plain non-git directory).
export async function listRepos() {
  const { repos } = await orca(['repo', 'list']);
  return (repos || []).map((r) => ({
    id: r.id,
    name: r.displayName || r.name || String(r.path).split(/[\\\/]/).filter(Boolean).pop(),
    path: r.path,
    kind: r.kind === 'folder' ? 'folder' : 'git',
  }));
}

const badRequest = (m) => Object.assign(new Error(m), { status: 400 });

// Name of a new worktree: it becomes a directory and a branch name, so keep it to a conservative character set
// (no leading dash/dot, no "..", no trailing dot or ".lock", no Windows device names)
export const WORKSPACE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function validWorkspaceName(n) {
  return (
    typeof n === 'string' &&
    WORKSPACE_NAME.test(n) &&
    !n.includes('..') &&
    !/\.$|\.lock$/i.test(n) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)
  );
}

// `orca worktree create` in a registered git project. argv only (never a shell); --setup skip so repo setup hooks
// (pnpm install ...) are not run; --no-parent so it is not linked to whatever workspace the bridge happens to run in.
export async function createWorktree({ repoId, name }) {
  if (!validWorkspaceName(name)) throw badRequest('bad workspace name (letters, digits, . _ - ; max 64; must start with a letter or digit)');
  if (typeof repoId !== 'string' || !repoId) throw badRequest('missing repoId');
  const repo = (await listRepos()).find((r) => r.id === repoId);
  if (!repo) throw badRequest('unknown repo');
  if (repo.kind === 'folder') throw badRequest('folder projects have no worktrees; pick a git project');
  const r = await orca(['worktree', 'create', '--repo', `id:${repo.id}`, '--name', name, '--no-parent', '--setup', 'skip'], { timeoutMs: 120_000 });
  const w = r?.worktree ?? r;
  return { id: w?.id ?? null, workspace: w?.id && w?.path ? toWorkspace({ ...w, isMainWorktree: false, displayName: w.displayName || name }) : null };
}

const samePath = (a, b) => {
  const n = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

// `orca repo add` for an existing directory. The directory must exist and be an absolute path. Adding a path that is already
// registered is not an error: the existing project is used. Returns the workspace id of the project's main worktree (for a
// folder project Orca synthesizes it as `<repoId>::<path>`), or null if `worktree list` does not show it.
export async function addFolder({ path, kind = 'folder' }) {
  if (kind !== 'git' && kind !== 'folder') throw badRequest('kind must be git or folder');
  if (typeof path !== 'string' || !path.trim() || path.length > 1024 || /[\u0000-\u001f]/.test(path)) throw badRequest('bad path');
  const abs = path.trim();
  if (!isAbsolute(abs)) throw badRequest('path must be absolute');
  const st = await stat(abs).catch(() => null);
  if (!st?.isDirectory()) throw badRequest('path is not an existing directory');
  const dir = resolve(abs);
  let repo = (await listRepos()).find((r) => samePath(r.path, dir));
  let existing = !!repo;
  if (!repo) {
    const r = await orca(['repo', 'add', '--path', dir, '--kind', kind], { timeoutMs: 60_000 });
    const id = r?.repo?.id ?? r?.id ?? r?.repoId;
    repo = (await listRepos()).find((x) => (id ? x.id === id : samePath(x.path, dir)));
    if (!repo) throw new Error('repo add finished but the project is not listed');
  }
  const { worktrees } = await orca(['worktree', 'list', '--repo', `id:${repo.id}`]);
  const main = (worktrees || []).find((w) => !w.isArchived && w.isMainWorktree) ?? (worktrees || []).find((w) => !w.isArchived);
  return { id: main?.id ?? null, repoId: repo.id, kind: repo.kind, existing, workspace: main ? toWorkspace(main) : null };
}

// 新規セッションの最初の指示(自由文)。音声の文字起こし結果が入る。
// 制御文字(ESC などは PTY にそのまま届く)と改行は空白にし、長さを制限する。空なら null(指示なしで起動)
export const MAX_PROMPT_CHARS = 2000;
export function cleanPromptText(v) {
  if (v == null) return null;
  if (typeof v !== 'string') throw Object.assign(new Error('bad session request: promptText must be a string'), { status: 400 });
  const text = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > MAX_PROMPT_CHARS) throw Object.assign(new Error(`bad session request: promptText is too long (max ${MAX_PROMPT_CHARS})`), { status: 400 });
  return text || null;
}

// Orca can launch these agents itself (`orca agent installed`). Cached for a minute; a failed lookup means "none" (-> terminal fallback).
let launchable = { at: 0, ids: new Set() };
export async function canLaunch(orcaAgent) {
  if (Date.now() - launchable.at > 60_000) {
    const r = await orca(['agent', 'installed']).catch(() => null);
    launchable = { at: Date.now(), ids: new Set((r?.agents || []).map((a) => a.id)) };
  }
  return launchable.ids.has(orcaAgent);
}
export const resetLaunchable = () => { launchable = { at: 0, ids: new Set() }; };

// --worktree selector for a workspace id from /api/workspaces: folder workspaces are "folder:<id>", everything else is "<repoId>::<path>" (or a worktree id)
const worktreeSelector = (id) => (/^folder:/.test(id) ? id : `id:${id}`);

// The chat/terminal handle the G2 uses afterwards, from the result of `orca agent launch`:
// outcome.kind 'structured' = a chat (outcome.sessionId is the Orca session id -> "chat:<id>"), 'terminal' = a CLI terminal (outcome.handle)
export function launchHandle(result) {
  const out = result?.outcome ?? result?.launch?.outcome ?? {};
  if (out.kind === 'terminal' && TERMINAL.test(out.handle || '')) return out.handle;
  if (out.kind === 'structured' || out.sessionId) {
    const id = [out.sessionId, out.handle, out.paneKey].map((v) => String(v ?? '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0]).find(Boolean);
    if (id) return CHAT + id.toLowerCase();
  }
  throw new Error('agent launch returned no session handle');
}

// 起動途中に送った入力は失われるので、TUI が落ち着くのを確認してから送る(端末用)
async function sendFirstPrompt(handle, prompt) {
  if (isChat(handle)) {
    await sendToChat(handle, prompt);
    return { handle, sent: true };
  }
  const w = await orca(
    ['terminal', 'wait', '--terminal', handle, '--for', 'tui-idle', '--timeout-ms', '60000'],
    { timeoutMs: 70000 },
  ).catch(() => null); // タイムアウトは ok:false + 非ゼロ終了で返る
  if (!w?.wait?.satisfied) return { handle, sent: false, reason: 'notReady' };
  // 初回フォルダの信頼確認などのダイアログに指示を打ち込まないよう、画面を見てから送る
  const { terminal } = await orca(['terminal', 'read', '--terminal', handle, '--screen']);
  if (/Enter to confirm|trust this folder|Do you want to/i.test((terminal.tail || []).join('\n'))) {
    return { handle, sent: false, reason: 'dialog' };
  }
  await sendToThread(handle, prompt, true);
  return { handle, sent: true };
}

// Starts an agent. With orcaAgent (an id Orca can launch) it goes through `orca agent launch`, exactly like a new agent tab in Orca:
// it follows the user's Chat | CLI choice, so the session shows up in Orca's own session list; the handle is chat:<id> or term_...
// (the app opens either). Otherwise (agents Orca cannot launch) it falls back to a visible terminal running `command`.
export async function startSession({ workspaceId, command, prompt, orcaAgent, model = 'default' }) {
  prompt = cleanPromptText(prompt); // 何かを起動する前に検証する
  if (orcaAgent) {
    const args = ['agent', 'launch', '--agent', orcaAgent, '--worktree', worktreeSelector(workspaceId)];
    if (model !== 'default') args.push('--model', model);
    if (prompt) args.push(`--prompt=${prompt}`); // --prompt=<値> の形: 「-」で始まる文章が別のフラグと解釈されない
    const r = await orca(args, { timeoutMs: 90_000 });
    const handle = launchHandle(r);
    if (!prompt) return { handle, sent: false };
    // Orca delivers the first prompt itself. Only when it says it did not, send it the old way
    if (!/"outcome"\s*:\s*"not-delivered"/.test(JSON.stringify(r))) return { handle, sent: true };
    return sendFirstPrompt(handle, prompt).catch(() => ({ handle, sent: false, reason: 'notReady' }));
  }
  const created = await orca(['terminal', 'create', '--worktree', worktreeSelector(workspaceId), '--command', command, '--focus']);
  const handle = created.terminal?.handle || created.handle;
  if (!handle) throw new Error('terminal create returned no handle');
  if (!prompt) return { handle, sent: false };
  return sendFirstPrompt(handle, prompt);
}
