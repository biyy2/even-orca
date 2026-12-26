// 接続コードと接続先の解決。接続先は Tailscale のアドレス(100.64.0.0/10 の IP または *.ts.net)だけを受け付ける。
// 外部のサービス(連絡板・トンネル)は使わない。
//
// 受け付ける入力:
//   eho2.<base64url(JSON {"b":["https://host.ts.net","http://100.x.y.z:8787"],"k":"<token>"})>   ← npm run pair が出力
//   http://100.x.y.z:8787#<token>   /   100.x.y.z:8787 <token>        ← 手入力(接続先 + トークン)

export type Pairing = { bases: string[]; token: string };

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

// Tailscale の CGNAT(100.64.0.0/10)・MagicDNS(*.ts.net)・開発用のループバックだけ許可する
export function isAllowedHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]') return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) return Number(m[1]) === 100 && Number(m[2]) >= 64 && Number(m[2]) <= 127;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(h);
}

// "100.x.y.z:8787" のようにスキーム無しなら http:// を補う(*.ts.net は https://)。不正なら null
export function normalizeBase(input: string): string | null {
  let s = input.trim().replace(/\/+$/, '');
  if (!s) return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = (/\.ts\.net(:\d+)?$/i.test(s) ? 'https://' : 'http://') + s;
  try {
    const u = new URL(s);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !isAllowedHost(u.hostname)) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

function b64urlDecode(s: string): string {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  return atob(b + '='.repeat((4 - (b.length % 4)) % 4));
}

export function parseCode(code: string): Pairing | null {
  const c = code.trim();
  if (c.startsWith('eho2.')) {
    try {
      const j = JSON.parse(b64urlDecode(c.slice(5)));
      const bases = (Array.isArray(j.b) ? j.b : []).map((b: unknown) => normalizeBase(String(b))).filter(Boolean) as string[];
      return bases.length && typeof j.k === 'string' && TOKEN_RE.test(j.k) ? { bases, token: j.k } : null;
    } catch {
      return null;
    }
  }
  // 手入力形式: "<接続先>#<トークン>" か "<接続先> <トークン>"
  const m = c.match(/^(\S+?)(?:#|\s+)([A-Za-z0-9_-]{8,128})$/);
  if (!m) return null;
  const base = normalizeBase(m[1]);
  return base ? { bases: [base], token: m[2] } : null;
}

// 設定画面の「接続先 URL」「トークン」2欄から保存用の接続コードを作る
export function buildCode(url: string, token: string): string | null {
  const base = normalizeBase(url);
  const k = token.trim();
  if (!base || !TOKEN_RE.test(k)) return null;
  return 'eho2.' + btoa(JSON.stringify({ b: [base], k })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function alive(base: string, ms: number): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return (await fetch(`${base}/healthz`, { signal: ctl.signal })).ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// 優先順に /healthz を試し、最初につながった接続先を返す(全部だめなら null)
export async function resolveBase(p: Pairing, ms = 5000): Promise<string | null> {
  for (const b of p.bases) if (await alive(b, ms)) return b;
  return null;
}

// QR 自動ペアリング: URL の #pair=<code>(推奨・サーバーやログに残らない)または ?pair=<code> から接続コードを取り出す。
// evenhub qr は & を &amp; にすることがあるので "amp;pair" も受ける。値は URL デコード済み(二重エンコードも1回だけ解く)。
// found: pair パラメータが URL に存在した(=アドレスバーから消す必要がある)  /  value: デコード済みの値(無ければ null)
// search: pair を除いた残りのクエリ("" か "?a=b")。ハッシュの pair は常に捨てる想定(呼び出し側で location.pathname + search に置換)
export type PairParam = { found: boolean; value: string | null; search: string };

const PAIR_KEYS = ['pair', 'amp;pair'];

function decodeOnce(v: string): string {
  if (!/%[0-9a-f]{2}/i.test(v)) return v;
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

export function extractPairParam(hash: string, search: string): PairParam {
  const h = new URLSearchParams((hash || '').replace(/^#/, ''));
  const q = new URLSearchParams((search || '').replace(/^\?/, ''));
  let found = false;
  let value: string | null = null;
  for (const src of [h, q]) {
    for (const k of PAIR_KEYS) {
      if (!src.has(k)) continue;
      found = true;
      const v = decodeOnce((src.get(k) ?? '').trim());
      if (value == null && v) value = v;
    }
  }
  for (const k of PAIR_KEYS) q.delete(k);
  const rest = q.toString();
  return { found, value, search: rest ? `?${rest}` : '' };
}
