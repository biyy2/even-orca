// Which agents can be started from G2, and how each one is launched.
// Pure helpers (no Orca calls; process execution and PATH lookup are injected) so they can be unit-tested.

// Command and model ids end up in a shell command line, so only a conservative character set is allowed.
// (No brackets/spaces/quotes: ids such as `claude-sonnet-4-6[1m]` are glob patterns in zsh/bash and are never offered.)
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/\-]*$/;
export const isSafeId = (s) => typeof s === 'string' && s.length <= 80 && SAFE.test(s);

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

// `<command> --model <id>` for every agent; "default" means the agent's own default model.
// `known` = the models this agent may be started with (always "default", plus whatever was discovered on this PC).
export function sessionCommand(agent, model, known = ['default', ...(agent?.models || [])]) {
  if (!agent || !Array.isArray(known)) throw bad('bad session request: unknown agent');
  if (model !== 'default' && !isSafeId(model)) throw bad('bad session request: invalid model id');
  if (model !== 'default' && !known.includes(model)) throw bad(`bad session request: unknown model "${model}" for ${agent.id}`);
  return model === 'default' ? agent.command : `${agent.command} ${agent.modelFlag || '--model'} ${model}`;
}

// Config sanity: every agent needs an id and a plain command name. Model lists are NOT configured any more
// (they are discovered on the host PC); an optional `models` array is only a manual extra for CLIs that cannot list models.
export function validateAgents(agents) {
  const seen = new Set();
  for (const a of agents) {
    if (!a?.id || !isSafeId(a.id) || seen.has(a.id)) throw new Error(`bad agent id: ${a?.id}`);
    seen.add(a.id);
    if (!isSafeId(a.command || '')) throw new Error(`bad agent command for ${a.id}`);
    if (a.models !== undefined && !(Array.isArray(a.models) && a.models.every((m) => m === 'default' || isSafeId(m)))) {
      throw new Error(`bad model list for ${a.id}`);
    }
    if (a.aliases !== undefined && !(Array.isArray(a.aliases) && a.aliases.every(isSafeId))) throw new Error(`bad aliases for ${a.id}`);
    if (a.orcaAgent !== undefined && !isSafeId(a.orcaAgent)) throw new Error(`bad orcaAgent for ${a.id}`);
    if (a.modelsCommand !== undefined && !(Array.isArray(a.modelsCommand) && a.modelsCommand.every((x) => typeof x === 'string' && /^[A-Za-z0-9._:/\-]+$/.test(x)))) {
      throw new Error(`bad modelsCommand for ${a.id}`);
    }
  }
  return agents;
}

// ---- Installed-CLI detection ----

// Finds out whether an agent's CLI is really installed. `which(cmd)` must return every match on PATH (plus the usual install dirs).
// - the agent's own command is tried first, then its aliases (e.g. Cursor's CLI is `cursor-agent`, newer builds also call it `agent`)
// - when the agent sets `pathHint`, an alias only counts if its path contains it (a bare `agent` that is not Cursor's is ignored)
// - paths containing one of `notPathContaining` are launcher stubs, not the CLI (e.g. VS Code's `copilot-shim` prints "Copilot CLI was not found")
// Returns { command, path } (command = the name to run in the terminal) or null.
export function detectCli(agent, which) {
  const hint = (agent.pathHint || '').toLowerCase();
  const stubs = (agent.notPathContaining || []).map((s) => s.toLowerCase());
  for (const name of [agent.command, ...(agent.aliases || [])]) {
    const isAlias = name !== agent.command;
    for (const p of which(name)) {
      const low = p.toLowerCase();
      if (stubs.some((s) => low.includes(s))) continue;
      if (isAlias && hint && !low.includes(hint)) continue;
      return { command: name, path: p };
    }
  }
  return null;
}

// ---- Model discovery (always on the host PC, never from a static list) ----

// `agy models` prints a banner line and then `<id>\t<label>` rows. Take the first column of every row that looks like a model id.
// Ids that are not shell-safe (e.g. `claude-sonnet-4-6[1m]`) are dropped.
export function parseModelList(stdout, max = 19) {
  const out = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const id = line.split(/\t| {2,}/)[0].trim();
    if (id && isSafeId(id) && !id.endsWith('.') && id !== 'default' && !out.includes(id)) out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

// `orca agent models --json` -> Map(orca agent id -> safe model ids).
// Accepts the all-agents shape `[{ agent, models: [{ id }] }]` and the single-agent shape `{ agent, models }`;
// entries without a listing (unavailable / error / no models) are skipped, so those agents fall back to "default".
export function parseOrcaModels(result, max = 19) {
  const out = new Map();
  const rows = Array.isArray(result) ? result : result && typeof result === 'object' ? [result] : [];
  for (const row of rows) {
    if (!row || typeof row.agent !== 'string' || !Array.isArray(row.models)) continue;
    const ids = [];
    for (const m of row.models) {
      const id = typeof m === 'string' ? m : m?.id;
      if (isSafeId(id) && id !== 'default' && !ids.includes(id)) ids.push(id);
      if (ids.length >= max) break;
    }
    if (ids.length) out.set(row.agent, ids);
  }
  return out;
}

// Per-agent model list with an in-memory TTL cache (stale-while-revalidate). It never blocks a request for long:
// the first call may wait `waitMs` for a slow CLI, after that the cached list is returned immediately while a refresh
// runs in the background. Sources, in order:
//   1. `orca agent models` (one call covers every Orca-managed agent: claude, codex, antigravity, ...), via `orcaModels()`
//   2. the agent's own `modelsCommand` (e.g. `agy models`) when Orca did not list it
// Nothing found / failed / timed out -> only "default". A failed probe is retried after `failTtlMs`, a good one after `ttlMs`.
// `run(file, args, { timeout })` resolves to { stdout }; `orcaModels()` resolves to the JSON result of `orca agent models`.
export function createModelCatalog({ run, orcaModels, ttlMs = 5 * 60_000, failTtlMs = 30_000, timeoutMs = 15_000, now = Date.now, max = 19 }) {
  const state = new Map(); // agent id -> { models: string[] | null, at, ok, origin }
  const inflight = new Map();
  const batch = { at: 0, ok: false, map: new Map(), p: null };

  function loadBatch(force) {
    if (!orcaModels) return Promise.resolve(batch.map);
    if (batch.p) return batch.p;
    if (!force && batch.at && now() - batch.at < (batch.ok ? ttlMs : failTtlMs)) return Promise.resolve(batch.map);
    batch.p = Promise.resolve()
      .then(() => orcaModels())
      .then((r) => {
        const map = parseOrcaModels(r, max);
        // keep the previous map if the new answer is empty (Orca restarting etc.)
        if (map.size) Object.assign(batch, { map, ok: true });
        else batch.ok = false;
      })
      .catch(() => { batch.ok = false; })
      .then(() => { batch.at = now(); return batch.map; })
      .finally(() => { batch.p = null; });
    return batch.p;
  }

  function refresh(agent, exe, { force = false } = {}) {
    if (inflight.has(agent.id)) return inflight.get(agent.id);
    const prev = state.get(agent.id);
    const p = (async () => {
      let models = null;
      let origin = null;
      const fromOrca = (await loadBatch(force)).get(agent.orcaAgent || agent.id);
      if (fromOrca?.length) [models, origin] = [fromOrca, 'orca'];
      else if (agent.modelsCommand && exe) {
        const { stdout } = await run(exe, agent.modelsCommand, { timeout: timeoutMs });
        const list = parseModelList(stdout, max);
        if (list.length) [models, origin] = [list, 'cli'];
      }
      state.set(agent.id, models ? { models, at: now(), ok: true, origin } : { models: prev?.models ?? null, at: now(), ok: false, origin: prev?.origin ?? null });
    })()
      // A failing probe is retried after failTtlMs, not on every request; the last good list keeps being used
      .catch(() => state.set(agent.id, { models: prev?.models ?? null, at: now(), ok: false, origin: prev?.origin ?? null }))
      .finally(() => inflight.delete(agent.id));
    inflight.set(agent.id, p);
    return p;
  }

  const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  const stale = (st) => !st || now() - st.at >= (st.ok ? ttlMs : failTtlMs);
  const extras = (agent) => agent.models || [];

  return {
    refresh,
    // { models: ['default', ...], discovered: boolean, origin } - always resolves quickly
    async models(agent, exe, { waitMs = 0 } = {}) {
      let st = state.get(agent.id);
      if (stale(st)) {
        const p = refresh(agent, exe);
        if (!st && waitMs > 0) {
          await Promise.race([p, sleep(waitMs)]);
          st = state.get(agent.id);
        }
      }
      const found = st?.models;
      return {
        models: [...new Set(['default', ...extras(agent), ...(found || [])])],
        discovered: Boolean(found?.length),
        origin: st?.origin ?? null,
      };
    },
    // Every id this agent may be started with: "default", manual extras and whatever the probes reported (kept even when stale)
    known(agent) {
      return [...new Set(['default', ...extras(agent), ...(state.get(agent.id)?.models || [])])];
    },
    // A requested model that is not known yet: probe again now (at most once per `minGapMs`) and wait up to `waitMs` for it
    async ensure(agent, exe, model, { waitMs = 15_000, minGapMs = 30_000 } = {}) {
      if (model === 'default' || this.known(agent).includes(model)) return;
      const st = state.get(agent.id);
      if (st && now() - st.at < minGapMs && !inflight.has(agent.id)) return;
      await Promise.race([refresh(agent, exe, { force: true }), sleep(waitMs)]);
    },
    clear: () => { state.clear(); Object.assign(batch, { at: 0, ok: false, map: new Map(), p: null }); },
  };
}

// Provider list for the app: only CLIs that are really installed on this PC, with their model list and usage-limit note.
// `detect(agent)` -> { command, path } | null, `models(agent, detected)` -> string[], `summarize(limit)` -> { ok, note }.
export async function buildProviders(agents, { limits = {}, detect, models, summarize }) {
  const rows = await Promise.all(
    agents.map(async (a) => {
      const found = detect(a);
      if (!found) return null;
      const lim = summarize(limits[a.id]);
      return { id: a.id, models: await models(a, found), ok: lim.ok, note: lim.note };
    }),
  );
  return rows.filter(Boolean);
}
