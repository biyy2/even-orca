// Custom session order chosen by the user (G2 "Manage sessions" / phone settings). Persisted in
// bridge/order.json (git-ignored) as a plain list of handles. It never touches Orca itself.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dirOf } from './platform.mjs';
import { checkHandle } from './orca.mjs';

let file = join(dirOf(import.meta.url), 'order.json');
const MAX = 500;

// Tests point this at a temp file so the real order is never touched.
export function setOrderFile(f) {
  file = f;
}

export function loadOrder() {
  try {
    if (!existsSync(file)) return [];
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(j.order) ? [...new Set(j.order.filter((h) => typeof h === 'string'))] : [];
  } catch {
    return []; // a corrupt file must never take the bridge down
  }
}

function save(order) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, order: order.slice(0, MAX) }, null, 2));
  renameSync(tmp, file);
}

// Ordered handles first (in the chosen order), then new / unordered sessions in their incoming (default) order.
export function applyOrder(threads, order = loadOrder()) {
  if (!order.length) return threads;
  const rank = new Map(order.map((h, i) => [h, i]));
  const known = threads.filter((t) => rank.has(t.handle)).sort((a, b) => rank.get(a.handle) - rank.get(b.handle));
  return [...known, ...threads.filter((t) => !rank.has(t.handle))];
}

// Persist the full visible order. Handles that are currently not visible (e.g. hidden sessions) keep their
// old relative position behind it, so restoring a session puts it back where it was.
export function setOrder(visible) {
  const v = [...new Set(visible.map(checkHandle))];
  const keep = new Set(v);
  save([...v, ...loadOrder().filter((h) => !keep.has(h))]);
  return { order: v };
}

// Pure helper: move `handle` one step up/down inside `handles` (no-op at the ends / for unknown handles).
export function moved(handles, handle, direction) {
  const i = handles.indexOf(handle);
  const j = direction === 'up' ? i - 1 : direction === 'down' ? i + 1 : -1;
  if (i < 0 || j < 0 || j >= handles.length) return [...handles];
  const out = [...handles];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// Move one session in the list the user currently sees (`threads` = visible threads, already ordered).
export function move(threads, handle, direction) {
  if (direction !== 'up' && direction !== 'down') throw Object.assign(new Error('bad direction'), { status: 400 });
  const h = checkHandle(handle);
  const cur = threads.map((t) => t.handle);
  if (!cur.includes(h)) throw Object.assign(new Error('unknown session'), { status: 404 });
  const next = moved(cur, h, direction);
  setOrder(next);
  return { order: next, position: next.indexOf(h) + 1, total: next.length };
}

export function forget(handle) {
  const h = checkHandle(handle);
  save(loadOrder().filter((x) => x !== h));
}

export function resetOrder() {
  save([]);
  return { order: [] };
}
