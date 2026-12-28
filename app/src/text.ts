// グラスの表示上限はバイト数で決まる(リスト項目 63B / テキスト 999B)。日本語は1文字3バイト。
const enc = new TextEncoder();

export function clipBytes(s: string, max: number): string {
  if (enc.encode(s).length <= max) return s;
  let out = '';
  for (const ch of s) {
    if (enc.encode(out + ch + '…').length > max) break;
    out += ch;
  }
  return out + '…';
}

// 末尾を残して先頭を落とす(ターミナルは最新が下にあるため)
export function tailBytes(s: string, max: number): string {
  if (enc.encode(s).length <= max) return s;
  const chars = [...s];
  let out = '';
  for (let i = chars.length - 1; i >= 0; i--) {
    if (enc.encode(chars[i] + out).length > max - 3) break;
    out = chars[i] + out;
  }
  return '…' + out;
}

// 表示行数で末尾を切る。1行 = 半角約56字(全角約28字)。折り返しを見積もって最新 maxRows 行分だけ残す
const COLS = 54;
const width = (s: string) => [...s].reduce((n, c) => n + (/[ᄀ-￿]/.test(c) ? 2 : 1), 0);

export function tailRows(s: string, maxRows: number): string {
  const out: string[] = [];
  let rows = 0;
  for (const line of s.split('\n').reverse()) {
    const r = Math.max(1, Math.ceil(width(line) / COLS));
    if (rows + r > maxRows) {
      const room = maxRows - rows;
      if (room > 0) out.unshift('…' + [...line].slice(-Math.floor((room * COLS) / 2)).join(''));
      break;
    }
    out.unshift(line);
    rows += r;
  }
  return out.join('\n');
}

// 全文を表示行(1行 = COLS 桁)に分ける。tailRows と同じ幅の見積もり(全角 = 2桁)。空行は残す。
// 長い行は COLS 桁で折り返す(行の後半に空白があればそこで区切る)
export function wrapRows(s: string, cols = COLS): string[] {
  const rows: string[] = [];
  for (const line of s.split('\n')) {
    if (width(line) <= cols) {
      rows.push(line);
      continue;
    }
    let cur: string[] = [];
    let w = 0;
    for (const ch of line) {
      const cw = width(ch);
      if (w + cw > cols) {
        const sp = cur.lastIndexOf(' ');
        if (ch !== ' ' && sp > cur.length / 2) {
          // 単語の途中なら直前の空白で区切る
          rows.push(cur.slice(0, sp).join(''));
          cur = cur.slice(sp + 1);
        } else {
          rows.push(cur.join(''));
          cur = [];
        }
        w = width(cur.join(''));
        if (ch === ' ') continue; // 行頭に空白を残さない
      }
      cur.push(ch);
      w += cw;
    }
    rows.push(cur.join(''));
  }
  return rows;
}

// 表示行 rows の一部を見せる。offset = 一番下から何行さかのぼるか(0 = 最新)。
// viewRows 行ぶんを rows[total-offset-viewRows .. total-offset) から取り、maxBytes を超える時は上側を削る
export function scrollWindow(rows: string[], offset: number, viewRows = 8, maxBytes = 999) {
  const total = rows.length;
  const maxOffset = Math.max(0, total - viewRows);
  const off = Math.min(maxOffset, Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0)));
  const end = total - off;
  const text = tailBytes(rows.slice(Math.max(0, end - viewRows), end).join('\n'), maxBytes);
  return { text, offset: off, total, maxOffset };
}

// 表示行が変わった時(下に追記・上が削られた等)に、読んでいる位置を保つ offset を返す。
// 見えている窓の下端付近の行(直前 2 行)を新しい行の中から探し、同じ内容の下からの距離を返す。見つからなければ行数の増減ぶん補正する
export function anchorOffset(prev: string[], next: string[], offset: number): number {
  if (offset <= 0) return 0;
  const end = prev.length - offset; // 見えている窓の終端(含まない)
  if (end <= 0) return Math.max(0, offset + next.length - prev.length);
  const key = prev.slice(Math.max(0, end - 2), end);
  let best = -1;
  for (let i = 0; i + key.length <= next.length; i++) {
    if (key.every((k, j) => next[i + j] === k) && (best < 0 || Math.abs(i + key.length - end) < Math.abs(best + key.length - end))) best = i;
  }
  return best >= 0 ? next.length - (best + key.length) : Math.max(0, offset + next.length - prev.length);
}

// 使用量(GET /api/usage): rateLimits には設定フラグ等も混ざるので provider を持つ項目だけを使う。
// status が ok のものは 5h / 週の使用率とリセット時刻、それ以外は unavailable に集める
type UsageLimit = { usedPercent: number; resetDescription: string } | null | undefined;
type UsageEntry = { provider?: string; status?: string; session?: UsageLimit; weekly?: UsageLimit };

export function usageRows(u: Record<string, unknown>, labels: { weekly: string; noInfo: string }) {
  const all = Object.entries(u ?? {}).filter((e): e is [string, UsageEntry] => !!e[1] && typeof e[1] === 'object' && 'provider' in e[1]);
  const rows = all
    .filter(([, v]) => v.status === 'ok')
    .map(([name, v]) => {
      const s = v.session ? `5h ${v.session.usedPercent}% (${v.session.resetDescription})` : '';
      const w = v.weekly ? `${labels.weekly} ${v.weekly.usedPercent}% (${v.weekly.resetDescription})` : '';
      return { name, text: [s, w].filter(Boolean).join(' / ') || labels.noInfo };
    });
  const unavailable = all.filter(([, v]) => v.status !== 'ok').map(([name]) => name);
  return { rows, unavailable };
}
