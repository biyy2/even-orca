// 接続コードで解決した中継サーバ(bridge/server.mjs, Tailscale 経由)の API クライアント。
import { demoCall } from './demo';
import type { Lang } from './i18n';
let token = '';
let base = '';

let lang: Lang = 'en';
let demo = false;

export function setApiLang(l: Lang) {
  lang = l;
}

// デモモードでは通信せず、アプリ内の架空データを返す
export function setDemo(on: boolean) {
  demo = on;
}

let resolveBase: (() => Promise<string | null>) | null = null;

export function setConnection(c: { token: string; base: string; resolve?: () => Promise<string | null> }) {
  token = c.token;
  base = c.base.replace(/\/+$/, '');
  resolveBase = c.resolve ?? null;
}

export const currentBase = () => base;

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  if (demo) return demoCall(lang, method, path, body) as T;
  if (!base) throw new Error('Bridge is not connected');
  const binary = body instanceof Uint8Array;
  const req = () =>
    fetch(`${base}${path}${path.includes('?') ? '&' : '?'}lang=${lang}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': binary ? 'application/octet-stream' : 'application/json',
      },
      body: binary ? (body as BodyInit) : body ? JSON.stringify(body) : undefined,
    });
  let res: Response;
  try {
    res = await req();
  } catch (e) {
    // つながらない = 別の接続先(Tailscale IP ↔ serve の HTTPS)なら届く可能性。全候補を引き直して1回だけやり直す
    const next = resolveBase && (await resolveBase().catch(() => null));
    if (!next || next === base) throw e;
    base = next;
    res = await req();
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data as T;
}

export type Thread = { handle: string; title: string; agent: string; state: 'idle' | 'busy' | 'unknown'; kind?: 'chat' | 'terminal'; hidden?: boolean; stale?: boolean };
export type Provider = { id: string; models: string[]; ok: boolean; note: string };
export type Workspace = { id: string; name: string };
export type Repo = { id: string; name: string; path: string; kind: 'git' | 'folder' };
export type CreatedWorkspace = { id: string | null; workspace?: Workspace | null; repoId?: string; existing?: boolean };

export const api = {
  health: () => call<{ ok: boolean }>('GET', '/healthz'),
  threads: () => call<Thread[]>('GET', '/api/threads'),
  // Manage sessions: active sessions (hidden:false, in the custom order) followed by hidden ones (hidden:true)
  allThreads: () => call<Thread[]>('GET', '/api/threads?includeHidden=1'),
  move: (handle: string, direction: 'up' | 'down') => call<{ position: number; total: number }>('POST', '/api/move', { handle, direction }),
  thread: (handle: string) => call<{ text: string }>('GET', `/api/thread?handle=${encodeURIComponent(handle)}`),
  replies: () => call<string[]>('GET', '/api/replies'),
  reply: (handle: string, index: number) => call<{ sent: string }>('POST', '/api/reply', { handle, index }),
  transcribe: (pcm: Uint8Array) => call<{ text: string }>('POST', '/api/transcribe', pcm),
  say: (handle: string, text: string) => call<{ sent: string }>('POST', '/api/say', { handle, text }),
  capabilities: () => call<{ voice: boolean; voiceReason: string | null }>('GET', '/api/capabilities'),
  hidden: () => call<{ handle: string; title: string; at: number }[]>('GET', '/api/hidden'),
  hide: (handle: string, title: string) => call<{ hidden: number }>('POST', '/api/hide', { handle, title }),
  unhide: (handle: string) => call<{ hidden: number }>('POST', '/api/unhide', { handle }),
  unhideAll: () => call<{ hidden: number }>('POST', '/api/unhide-all', {}),
  // terminals only (Orca can close a terminal; chats cannot be closed from the CLI)
  closeTerminal: (handle: string) => call<{ closed: boolean }>('POST', '/api/close', { handle }),
  providers: () => call<Provider[]>('GET', '/api/providers'),
  workspaces: () => call<Workspace[]>('GET', '/api/workspaces'),
  repos: () => call<Repo[]>('GET', '/api/repos'),
  // New git worktree in a registered project (repo setup hooks are skipped by the bridge)
  createWorktree: (repoId: string, name: string) => call<CreatedWorkspace>('POST', '/api/workspaces/create', { mode: 'worktree', repoId, name }),
  // Register an existing directory as a project (kind folder = a plain non-git directory)
  addFolder: (path: string, kind: 'git' | 'folder') => call<CreatedWorkspace>('POST', '/api/workspaces/create', { mode: 'folder', path, kind }),
  // promptText = the first instruction as free text (the voice step); empty/omitted = start without a prompt
  startSession: (req: { workspaceId: string; agent: string; model: string; promptText?: string }) =>
    call<{ handle: string; sent: boolean; reason?: string }>('POST', '/api/session', req),
};
