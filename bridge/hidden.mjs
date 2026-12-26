// Sessions the user removed from the G2 list. Orca has no "delete chat" command, so this is a local,
// reversible hide list persisted in bridge/hidden.json (git-ignored). It never touches Orca itself.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dirOf } from './platform.mjs';
import { checkHandle } from './orca.mjs';

let file = join(dirOf(import.meta.url), 'hidden.json');
const MAX = 500;

// Tests point this at a temp file so the real list is never touched.
export function setHiddenFile(f) {
  file = f;
}

function load() {
  try {
    if (!existsSync(file)) return {};
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return j && typeof j.hidden === 'object' && j.hidden ? j.hidden : {};
  } catch {
    return {}; // a corrupt file must never take the bridge down
  }
}

function save(hidden) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, hidden }, null, 2));
  renameSync(tmp, file);
}

export const hiddenHandles = () => new Set(Object.keys(load()));

export function listHidden() {
  return Object.entries(load())
    .map(([handle, v]) => ({ handle, title: v.title || '', at: v.at || 0 }))
    .sort((a, b) => b.at - a.at);
}

export function hide(handle, title = '') {
  const h = checkHandle(handle);
  const all = load();
  all[h] = { title: String(title || '').slice(0, 80), at: Date.now() };
  // keep the file bounded: drop the oldest entries first
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  for (const k of keys.slice(MAX)) delete all[k];
  save(all);
  return { hidden: Object.keys(all).length };
}

export function unhide(handle) {
  const h = checkHandle(handle);
  const all = load();
  delete all[h];
  save(all);
  return { hidden: Object.keys(all).length };
}

export function unhideAll() {
  save({});
  return { hidden: 0 };
}

export const withoutHidden = (threads) => {
  const h = hiddenHandles();
  return h.size ? threads.filter((t) => !h.has(t.handle)) : threads;
};

// Hidden sessions for the "Manage sessions" menu: live ones (with their current info) first, then entries whose
// session no longer exists in Orca (stale; kept so they can still be restored / cleaned up). All flagged hidden.
export function hiddenThreads(threads) {
  const all = load();
  const live = threads.filter((t) => t.handle in all).map((t) => ({ ...t, hidden: true }));
  const seen = new Set(live.map((t) => t.handle));
  const stale = listHidden()
    .filter((x) => !seen.has(x.handle))
    .map((x) => ({ handle: x.handle, title: x.title || x.handle, agent: '', state: 'unknown', kind: x.handle.startsWith('chat:') ? 'chat' : 'terminal', hidden: true, stale: true }));
  return [...live, ...stale];
}
