// ブリッジ側の純粋な処理のテスト。実行: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { which, findOrca, dirOf } from '../bridge/platform.mjs';
import { isTailscaleV4 } from '../bridge/tailscale.mjs';
import { voiceStatus } from '../bridge/whisper.mjs';
import { cleanScreen } from '../bridge/orca.mjs';

test('which finds node and rejects unknown commands', () => {
  assert.ok(which('node'));
  assert.equal(which('definitely-not-a-real-command-xyz'), null);
});

test('dirOf returns an OS path without a leading slash-drive artefact', () => {
  const d = dirOf(import.meta.url);
  assert.ok(!/^[\\/][A-Za-z]:/.test(d), d);
});

test('findOrca returns a string and never a .cmd wrapper', () => {
  assert.ok(!/\.(cmd|bat)$/i.test(findOrca()));
});

test('isTailscaleV4 covers 100.64.0.0/10 only', () => {
  assert.ok(isTailscaleV4('100.64.0.11'));
  assert.ok(isTailscaleV4('100.64.0.1'));
  assert.ok(isTailscaleV4('100.127.255.254'));
  assert.ok(!isTailscaleV4('100.128.0.1'));
  assert.ok(!isTailscaleV4('100.63.0.1'));
  assert.ok(!isTailscaleV4('192.168.1.1'));
});

test('voiceStatus never throws (whisper is optional)', () => {
  const v = voiceStatus();
  assert.equal(typeof v.ok, 'boolean');
});

test('cleanScreen still works', () => {
  assert.equal(cleanScreen(['hello', '', '']), 'hello');
});

// ---- Orca チャットセッション ----
import { chatId, chatState, formatChat, isChat, plainText, setExec, sendToThread, listThreads, readThread, hasNumberedMenu, normalizeHandle } from '../bridge/orca.mjs';

const SID = '218cba0d-8bd9-4a75-8c02-b6e5e3f433dc';

// orca CLI を差し替え、呼び出された引数を記録する(実際のセッションには触れない)
function mockOrca(respond) {
  const calls = [];
  setExec(async (_bin, args) => {
    calls.push(args);
    return { stdout: JSON.stringify({ ok: true, result: respond(args) }) };
  });
  return calls;
}

test('chatId accepts only chat:<uuid> handles', () => {
  assert.equal(chatId(`chat:${SID}`), `orca_session_id:${SID}`);
  assert.ok(isChat(`chat:${SID}`) && !isChat('term_abc'));
  for (const bad of ['term_abc', 'chat:', 'chat:../x', `chat:${SID} --now`, undefined, `chat:${SID}x`]) {
    assert.throws(() => chatId(bad), /bad chat handle/);
  }
});

test('chatState maps Orca agent states', () => {
  assert.equal(chatState('working'), 'busy');
  for (const s of ['done', 'waiting', 'blocked']) assert.equal(chatState(s), 'idle');
  assert.equal(chatState(undefined), 'unknown');
});

test('plainText strips markdown for the glasses', () => {
  assert.equal(plainText('## 제목\n**굵게** `코드`\n- 항목'), '제목\n굵게 코드\n・항목');
});

test('formatChat keeps recent messages, drops tools/system, marks user turns', () => {
  const out = formatChat({
    state: 'done',
    entries: [
      { kind: 'message', role: 'user', text: '이전 질문' },
      { kind: 'tool', name: 'Bash', state: 'completed' },
      { kind: 'message', role: 'system', text: '시스템 알림' },
      { kind: 'message', role: 'assistant', text: '**답변** 입니다' },
    ],
  });
  assert.equal(out, '> 이전 질문\n\n답변 입니다');
  assert.equal(formatChat({ state: 'working', entries: [{ kind: 'message', role: 'user', text: 'q' }] }), '> q\n\n…');
  assert.equal(formatChat({ entries: [] }), '');
});

test('formatChat caps the amount of text', () => {
  const out = formatChat({ entries: [{ kind: 'message', role: 'assistant', text: 'あ'.repeat(30000) }] });
  assert.ok(out.length <= 16100);
  assert.ok(out.startsWith('…'));
});

test('formatChat keeps up to 30 messages of history; a long newest reply does not push older ones out', () => {
  const entries = [];
  for (let i = 1; i <= 40; i++) entries.push({ kind: 'message', role: i % 2 ? 'user' : 'assistant', text: `message ${i} ${'x'.repeat(300)}` });
  entries.push({ kind: 'message', role: 'assistant', text: 'LONG' + 'y'.repeat(3000) });
  const out = formatChat({ state: 'done', entries });
  assert.ok(out.length <= 16100);
  // newest reply complete, older messages (not cut to 600 chars) still there
  assert.ok(out.endsWith('LONG' + 'y'.repeat(3000)));
  assert.ok(out.includes(`message 40 ${'x'.repeat(300)}`));
  assert.ok(out.includes(`> message 39 ${'x'.repeat(300)}`));
  assert.ok(!out.includes('message 11 ')); // beyond the 30 message limit (41 - 30 + 1 = 12 is the oldest)
  assert.ok(out.includes('message 12 '));
  assert.equal(out.split('\n\n').length, 30);
  // short messages: all 30 are kept
  const small = Array.from({ length: 50 }, (_, i) => ({ kind: 'message', role: 'assistant', text: `m${i + 1}` }));
  const parts = formatChat({ entries: small }).split('\n\n');
  assert.equal(parts.length, 30);
  assert.equal(parts[0], 'm21');
  assert.equal(parts.at(-1), 'm50');
});

test('formatChat over budget drops from the oldest end and marks it with …', () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({ kind: 'message', role: 'assistant', text: `${i}:` + 'z'.repeat(998) }));
  const out = formatChat({ entries }, { budget: 3500 });
  assert.ok(out.length <= 3500 + 5);
  assert.ok(out.startsWith('…'));
  assert.ok(out.includes('9:z') && out.includes('8:z') && out.includes('7:z'));
  assert.ok(!out.includes('\n\n0:z') && !out.includes('1:z'));
  // everything fits: no marker
  assert.ok(!formatChat({ entries: entries.slice(0, 2) }).startsWith('…'));
  assert.equal(formatChat({ state: 'working', entries: entries.slice(0, 1) }).endsWith('\n\n…'), true);
});

test('readChat asks Orca for 100 entries', async () => {
  let args;
  mockOrca((a) => ((args = a), { entries: [{ kind: 'message', role: 'user', text: 'hi' }] }));
  assert.equal(await readThread('chat:' + SID), '> hi');
  assert.equal(args[args.indexOf('--limit') + 1], '100');
});

test('listThreads merges chats and terminals, newest first, typed', async () => {
  mockOrca((args) =>
    args[0] === 'terminal'
      ? { terminals: [{ handle: 'term_1', connected: true, orphaned: false, agentIdentity: 'claude', title: '✳ 터미널', lastOutputAt: 200 }] }
      : {
          agents: [
            { kind: 'chat', orcaSessionId: SID, agent: 'claude', state: 'working', title: '채팅 A', updatedAt: 300 },
            { kind: 'chat', orcaSessionId: '0faae989-0000-4000-8000-000000000000', agent: 'antigravity', state: 'done', title: '채팅 B', updatedAt: 100 },
            { kind: 'terminal', orcaSessionId: SID.replace('2', '3'), agent: 'claude', title: '중복 터미널', updatedAt: 999 },
            { kind: 'chat', orcaSessionId: 'not-a-uuid', agent: 'claude', title: 'bad', updatedAt: 1 },
          ],
        },
  );
  const t = await listThreads();
  assert.deepEqual(t.map((x) => [x.kind, x.title, x.state]), [
    ['chat', '채팅 A', 'busy'],
    ['terminal', '터미널', 'idle'],
    ['chat', '채팅 B', 'idle'],
  ]);
  assert.equal(t[0].handle, `chat:${SID}`);
});

test('listThreads still returns terminals when `orca agent list` fails', async () => {
  setExec(async (_b, args) => {
    if (args[0] === 'agent') throw new Error('unknown command');
    return { stdout: JSON.stringify({ ok: true, result: { terminals: [{ handle: 'term_1', connected: true, agentIdentity: 'codex', title: 'x', lastOutputAt: 1 }] } }) };
  });
  assert.deepEqual((await listThreads()).map((x) => x.handle), ['term_1']);
});

test('readThread on a chat calls orca agent read and formats the result', async () => {
  const calls = mockOrca(() => ({ entries: [{ kind: 'message', role: 'assistant', text: 'hello' }] }));
  assert.equal(await readThread(`chat:${SID}`), 'hello');
  assert.deepEqual(calls[0].slice(0, 3), ['agent', 'read', `orca_session_id:${SID}`]);
});

test('sendToThread on a chat uses orca agent send --text= (mock only, never a real session)', async () => {
  const calls = mockOrca(() => ({ requestId: 'r1' }));
  await sendToThread(`chat:${SID}`, '--계속 해줘', true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['agent', 'send', '--id', `orca_session_id:${SID}`, '--text=--계속 해줘', '--json']);
  await assert.rejects(sendToThread('chat:evil', 'x', true), /bad chat handle/);
  assert.equal(calls.length, 1);
});

// 回帰: GET /api/thread?handle=… で "bad chat handle" になった。ブリッジが返す正しい形式(chat:<uuid>)は通るが、
// Windows の CRLF 出力のコピーや引用符付き・二重エンコードのハンドルは、末尾の \r などで UUID 検証に落ちていた。
test('regression: sloppy-but-recoverable chat handles are normalized before validation', async () => {
  const want = `orca_session_id:${SID}`;
  const sloppy = [`chat:${SID}\r`, `chat:${SID}\r\n`, ` chat:${SID} `, `"chat:${SID}"`, `<chat:${SID}>`, `chat%3A${SID}`, `chat%253A${SID}`, `CHAT:${SID}`];
  for (const h of sloppy) {
    assert.equal(chatId(normalizeHandle(h)), want, JSON.stringify(h));
    const calls = mockOrca(() => ({ entries: [{ kind: 'message', role: 'assistant', text: '안녕하세요' }] }));
    assert.equal(await readThread(h), '안녕하세요');
    assert.equal(calls[0][2], want);
  }
});

test('regression: normalization never lets a malformed chat handle through', async () => {
  const calls = mockOrca(() => ({ entries: [] }));
  for (const bad of [`chat:chat:${SID}`, `chat:${SID} --now`, `chat:${SID}x`, 'chat:', 'chat:../x', 'chat:%2e%2e']) {
    await assert.rejects(readThread(bad), /bad chat handle/, bad);
  }
  assert.equal(calls.length, 0);
  // ターミナルのハンドルはそのまま
  assert.equal(normalizeHandle('term_8933d5af-a4e0-44b6-ae7a-814dd809974a'), 'term_8933d5af-a4e0-44b6-ae7a-814dd809974a');
});

test('hasNumberedMenu is false for chats without calling orca', async () => {
  const calls = mockOrca(() => ({}));
  assert.equal(await hasNumberedMenu(`chat:${SID}`), false);
  assert.equal(calls.length, 0);
});

// ---- whisper の検出 ----
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { whisperBin, modelPath } from '../bridge/whisper.mjs';

test('whisper: WHISPER_BIN / WHISPER_MODEL override detection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eho-test-'));
  const bin = join(dir, 'whisper-cli.exe');
  const model = join(dir, 'ggml-x.bin');
  writeFileSync(bin, '');
  writeFileSync(model, '');
  const saved = { b: process.env.WHISPER_BIN, m: process.env.WHISPER_MODEL };
  try {
    process.env.WHISPER_BIN = bin;
    process.env.WHISPER_MODEL = model;
    assert.equal(whisperBin(), bin);
    assert.equal(modelPath(), model);
    assert.equal(voiceStatus().ok, true);
    process.env.WHISPER_MODEL = join(dir, 'missing.bin');
    assert.deepEqual(voiceStatus(), { ok: false, reason: 'noModel' });
    process.env.WHISPER_BIN = join(dir, 'missing.exe');
    assert.deepEqual(voiceStatus(), { ok: false, reason: 'noBinary' });
  } finally {
    for (const [k, v] of [['WHISPER_BIN', saved.b], ['WHISPER_MODEL', saved.m]]) v === undefined ? delete process.env[k] : (process.env[k] = v);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('whisper: repo-local tools/whisper install is auto-detected when present', { skip: !whisperBin() }, () => {
  assert.ok(whisperBin());
  assert.ok(modelPath().endsWith('.bin'));
});

// ---- Hide / unhide sessions (local list; never touches Orca) ----
import { readFileSync, existsSync } from 'node:fs';
import { checkHandle, closeTerminal } from '../bridge/orca.mjs';
import * as hidden from '../bridge/hidden.mjs';
import { buildProviders, createModelCatalog, detectCli, parseModelList, parseOrcaModels, sessionCommand, validateAgents } from '../bridge/providers.mjs';

const TERM = 'term_4dc36353-0195-4386-91cc-46a1bbbc2e11';

test('hide / unhide / unhide-all persist to a local file and filter the thread list', () => {
  const dir = mkdtempSync(join(tmpdir(), 'even-orca-hidden-'));
  const file = join(dir, 'hidden.json');
  hidden.setHiddenFile(file);
  const threads = [{ handle: `chat:${SID}` }, { handle: TERM }, { handle: 'term_00000000-0000-0000-0000-000000000000' }];
  assert.equal(hidden.withoutHidden(threads).length, 3);

  hidden.hide(`chat:${SID}`, 'Old chat');
  hidden.hide(` "${TERM}"\r\n`, 'Stale terminal'); // sloppy handles are normalized
  assert.ok(existsSync(file));
  assert.deepEqual(hidden.withoutHidden(threads).map((t) => t.handle), ['term_00000000-0000-0000-0000-000000000000']);
  assert.equal(hidden.listHidden().length, 2);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).hidden[`chat:${SID}`].title, 'Old chat');

  hidden.unhide(`chat:${SID}`);
  assert.equal(hidden.withoutHidden(threads).length, 2);
  hidden.unhideAll();
  assert.equal(hidden.withoutHidden(threads).length, 3);
  assert.equal(hidden.listHidden().length, 0);
});

test('hide rejects malformed handles and survives a corrupt file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'even-orca-hidden-'));
  const file = join(dir, 'hidden.json');
  hidden.setHiddenFile(file);
  for (const bad of ['', 'chat:../x', 'term_', '--flag', 'term_abc; rm -rf', undefined]) assert.throws(() => hidden.hide(bad), /bad (chat )?handle/);
  writeFileSync(file, '{not json');
  assert.deepEqual(hidden.listHidden(), []);
  hidden.hide(TERM, 't'); // recovers by rewriting the file
  assert.equal(hidden.listHidden().length, 1);
});

test('checkHandle accepts chat and terminal handles only', () => {
  assert.equal(checkHandle(`CHAT:${SID}`), `chat:${SID}`);
  assert.equal(checkHandle(TERM), TERM);
  assert.throws(() => checkHandle('term_x y'), /bad handle/);
});

test('closeTerminal uses `orca terminal close` for terminals (mock only) and refuses chats', async () => {
  const calls = mockOrca(() => ({ closed: true }));
  await closeTerminal(TERM);
  assert.deepEqual(calls[0], ['terminal', 'close', '--terminal', TERM, '--json']);
  await assert.rejects(() => closeTerminal(`chat:${SID}`), /chats cannot be closed/);
  assert.equal(calls.length, 1, 'no orca call was made for the chat');
});

// ---- Providers ----
const config = JSON.parse(readFileSync(new URL('../bridge/config.json', import.meta.url), 'utf8'));

test('config.json offers Claude, Codex, Antigravity, Gemini, Copilot and Cursor', () => {
  validateAgents(config.agents);
  const ids = config.agents.map((a) => a.id);
  for (const id of ['claude', 'codex', 'antigravity', 'gemini', 'copilot', 'cursor']) assert.ok(ids.includes(id), id);
});

test('sessionCommand builds `<cmd> --model <id>` and rejects unknown models', () => {
  const ag = config.agents.find((a) => a.id === 'antigravity');
  assert.equal(sessionCommand(ag, 'default'), 'agy');
  assert.equal(sessionCommand(ag, 'gemini-4-neon', ['default', 'gemini-4-neon']), 'agy --model gemini-4-neon');
  assert.throws(() => sessionCommand(ag, 'x; calc'), /bad session request/);
  assert.throws(() => sessionCommand(ag, 'gemini-9-unknown', ['default']), /unknown model/);
  assert.throws(() => sessionCommand(undefined, 'default'), /bad session request/);
});

test('validateAgents rejects unsafe commands / models / duplicate ids', () => {
  assert.throws(() => validateAgents([{ id: 'a', command: 'a & calc' }]), /bad agent command/);
  assert.throws(() => validateAgents([{ id: 'a', command: 'a', models: ['m; x'] }]), /bad model list/);
  assert.throws(() => validateAgents([{ id: 'a', command: 'a' }, { id: 'a', command: 'b' }]), /bad agent id/);
});

test('buildProviders returns only installed CLIs and applies usage limits', async () => {
  const have = new Set(['claude', 'antigravity', 'gemini']);
  const list = await buildProviders(config.agents, {
    limits: { claude: { status: 'ok' }, gemini: { status: 'limited' } },
    detect: (a) => (have.has(a.id) ? { command: a.command, path: '/x/' + a.command } : null),
    models: async () => ['default'],
    summarize: (rl) => (rl?.status === 'limited' ? { ok: false, note: 'limit' } : { ok: true, note: 'fine' }),
  });
  assert.deepEqual(list.map((p) => p.id), ['claude', 'antigravity', 'gemini']);
  const by = Object.fromEntries(list.map((p) => [p.id, p]));
  assert.equal(by.claude.ok, true);
  assert.equal(by.gemini.ok, false);
  assert.equal(by.gemini.note, 'limit');
  assert.equal(by.codex, undefined);
});

test('buildProviders returns an empty list (not an error) when no CLI is installed', async () => {
  const list = await buildProviders(config.agents, { detect: () => null, models: async () => ['default'], summarize: () => ({ ok: true, note: '' }) });
  assert.deepEqual(list, []);
});

// ---- Installed-CLI detection ----
const whichFrom = (table) => (cmd) => table[cmd] || [];

test('detectCli finds the agent command and ignores launcher stubs (VS Code copilot-shim)', () => {
  const copilot = config.agents.find((a) => a.id === 'copilot');
  const stub = 'C:\\Program Files\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe';
  assert.equal(detectCli(copilot, whichFrom({ copilot: [stub] })), null);
  // a real install later on PATH still wins over the stub
  assert.deepEqual(detectCli(copilot, whichFrom({ copilot: [stub, '/usr/local/bin/copilot'] })), { command: 'copilot', path: '/usr/local/bin/copilot' });
  assert.equal(detectCli(copilot, whichFrom({})), null);
});

test('detectCli: Cursor is cursor-agent, or the generic "agent" only when it lives in a Cursor dir', () => {
  const cursor = config.agents.find((a) => a.id === 'cursor');
  assert.deepEqual(detectCli(cursor, whichFrom({ 'cursor-agent': ['/h/.local/bin/cursor-agent'] })), { command: 'cursor-agent', path: '/h/.local/bin/cursor-agent' });
  assert.deepEqual(detectCli(cursor, whichFrom({ agent: ['/h/.cursor/bin/agent'] })), { command: 'agent', path: '/h/.cursor/bin/agent' });
  assert.deepEqual(detectCli(cursor, whichFrom({ agent: ['C:\\Users\\u\\AppData\\Local\\Cursor-Agent\\agent.cmd'] }))?.command, 'agent');
  // some other tool that happens to be called "agent" is not Cursor
  assert.equal(detectCli(cursor, whichFrom({ agent: ['/usr/bin/agent'] })), null);
});

test('detectCli falls back to aliases (agy / antigravity) and launches the command that was found', () => {
  const agy = config.agents.find((a) => a.id === 'antigravity');
  assert.deepEqual(detectCli(agy, whichFrom({ agy: ['/b/agy'] })), { command: 'agy', path: '/b/agy' });
  assert.deepEqual(detectCli(agy, whichFrom({ antigravity: ['/b/antigravity'] })), { command: 'antigravity', path: '/b/antigravity' });
});

test('detectCli sees real executables via PATH (platform.whichAll)', async () => {
  const { whichAll, cliDirs } = await import('../bridge/platform.mjs');
  assert.ok(whichAll('node').length >= 1);
  assert.deepEqual(whichAll('definitely-not-a-cli-xyz'), []);
  assert.ok(cliDirs().length > 0 && cliDirs().every((d) => typeof d === 'string'));
  const node = { id: 'n', command: 'node' };
  assert.equal(detectCli(node, (c) => whichAll(c))?.command, 'node');
});

// ---- Dynamic model discovery ----
const AGY_OUT = 'Fetching available models...\ngemini-2.5-flash\tGemini 2.5 Flash\r\ngemini-3.8-flash\tGemini 3.8 Flash\n\ngemini-pro-orchestrator\tOrchestrator\n';
// shape printed by `orca agent models --json` (trimmed): all-agents array; claude has an unsafe glob-like id, copilot has no listing
const ORCA_OUT = [
  { agent: 'claude', origin: 'probe', models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-4-6[1m]' }, { id: 'sonnet' }, { id: 'claude-opus-5-5' }] },
  { agent: 'codex', models: [{ id: 'gpt-6.1-sol', isDefault: true }, { id: 'gpt-5.5' }] },
  { agent: 'antigravity', models: [{ id: 'gemini-4-neon' }, { id: 'bad;id' }] },
  { agent: 'copilot', models: [] },
  { agent: 'weird' },
];

test('parseModelList reads `agy models` output and skips banners and unsafe ids', () => {
  assert.deepEqual(parseModelList(AGY_OUT), ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-pro-orchestrator']);
  assert.deepEqual(parseModelList('ok-1\tA\nbad;rm -rf /\tB\n$(calc)\tC\nclaude-sonnet-4-6[1m]\tD\n`x`\tE\nok-1\tdup'), ['ok-1']);
  assert.deepEqual(parseModelList('a1\nb2\nc3\nd4', 2), ['a1', 'b2']);
  assert.deepEqual(parseModelList(''), []);
  assert.deepEqual(parseModelList(undefined), []);
});

test('parseOrcaModels reads `orca agent models --json`, dedupes and drops unsafe ids / agents without a listing', () => {
  const m = parseOrcaModels(ORCA_OUT);
  assert.deepEqual([...m.keys()], ['claude', 'codex', 'antigravity']);
  assert.deepEqual(m.get('claude'), ['claude-opus-5-5', 'sonnet']);
  assert.deepEqual(m.get('antigravity'), ['gemini-4-neon']);
  // single-agent shape, junk and caps
  assert.deepEqual(parseOrcaModels({ agent: 'codex', models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, 2).get('codex'), ['a', 'b']);
  for (const junk of [null, undefined, 'text', 42, [], [null], { ok: false }]) assert.equal(parseOrcaModels(junk).size, 0);
});

test('model catalog: Orca list is fetched once for all agents, cached for the TTL, then refreshed in the background', async () => {
  let calls = 0;
  let t = 1000;
  const cat = createModelCatalog({ run: async () => ({ stdout: '' }), orcaModels: async () => (++calls, [{ agent: 'claude', models: [{ id: `c-${calls}` }] }, { agent: 'codex', models: [{ id: `x-${calls}` }] }]), ttlMs: 300_000, now: () => t });
  const claude = { id: 'claude', command: 'claude' };
  const codex = { id: 'codex', command: 'codex' };
  assert.deepEqual((await cat.models(claude, '/b/claude', { waitMs: 1000 })).models, ['default', 'c-1']);
  assert.deepEqual((await cat.models(codex, '/b/codex', { waitMs: 1000 })).models, ['default', 'x-1']);
  assert.equal(calls, 1, 'one orca call serves every agent');
  t += 299_000;
  await cat.models(claude, '/b/claude');
  assert.equal(calls, 1);
  t += 2_000; // TTL over: the stale list is returned at once, the refresh runs in the background
  assert.deepEqual((await cat.models(claude, '/b/claude')).models, ['default', 'c-1']);
  await cat.refresh(claude, '/b/claude');
  assert.equal(calls, 2);
  assert.deepEqual((await cat.models(claude, '/b/claude')).models, ['default', 'c-2']);
  // everything discovered so far stays valid
  assert.deepEqual(cat.known(claude).sort(), ['c-2', 'default']);
});

test('model catalog: `agy models` is the fallback when Orca does not list the agent', async () => {
  const agy = { id: 'antigravity', command: 'agy', modelsCommand: ['models'] };
  const viaCli = createModelCatalog({ run: async (f, a) => ({ stdout: `${f} ${a.join(' ')}\n${AGY_OUT}` }), orcaModels: async () => { throw new Error('orca down'); } });
  const r = await viaCli.models(agy, '/b/agy', { waitMs: 1000 });
  assert.deepEqual(r.models, ['default', 'gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-pro-orchestrator']);
  assert.equal(r.origin, 'cli');
  // Orca wins when it has a listing
  const both = createModelCatalog({ run: async () => ({ stdout: AGY_OUT }), orcaModels: async () => ORCA_OUT });
  assert.deepEqual((await both.models(agy, '/b/agy', { waitMs: 1000 })).models, ['default', 'gemini-4-neon']);
  assert.equal((await both.models(agy, '/b/agy')).origin, 'orca');
});

test('model catalog: no list command, slow or failing probes -> only "default" and never throw or block', async () => {
  const agy = { id: 'antigravity', command: 'agy', modelsCommand: ['models'] };
  const slow = createModelCatalog({ run: () => new Promise(() => {}), orcaModels: () => new Promise(() => {}) });
  const t0 = Date.now();
  assert.deepEqual((await slow.models(agy, '/b/agy', { waitMs: 50 })).models, ['default']);
  assert.ok(Date.now() - t0 < 1000);
  const boom = createModelCatalog({ run: async () => { throw new Error('ENOENT'); }, orcaModels: async () => { throw new Error('orca missing'); } });
  assert.deepEqual((await boom.models(agy, '/b/agy', { waitMs: 500 })).models, ['default']);
  const empty = createModelCatalog({ run: async () => ({ stdout: 'Fetching...\n' }), orcaModels: async () => [] });
  assert.equal((await empty.models(agy, '/b/agy', { waitMs: 500 })).discovered, false);
  // gemini / copilot / cursor: Orca has no listing, the CLI has no list command
  for (const id of ['gemini', 'copilot', 'cursor']) {
    assert.deepEqual((await empty.models({ id, command: id }, `/b/${id}`, { waitMs: 200 })).models, ['default']);
  }
  // no orca at all (older install)
  const noOrca = createModelCatalog({ run: async () => ({ stdout: '' }) });
  assert.deepEqual((await noOrca.models({ id: 'claude', command: 'claude' }, '/b/claude', { waitMs: 200 })).models, ['default']);
});

test('model catalog: a failure keeps the last good list and is retried soon, a success only after the TTL', async () => {
  let n = 0;
  let t = 0;
  const cat = createModelCatalog({ run: async () => ({ stdout: '' }), orcaModels: async () => { if (++n === 2) throw new Error('down'); return [{ agent: 'claude', models: [{ id: 'good-1' }] }]; }, ttlMs: 1000, failTtlMs: 100, now: () => t });
  const a = { id: 'claude', command: 'claude' };
  await cat.models(a, '/x', { waitMs: 500 });
  t = 2000;
  await cat.models(a, '/x');
  await cat.refresh(a, '/x'); // fails (call 2), keeps good-1
  assert.deepEqual((await cat.models(a, '/x')).models, ['default', 'good-1']);
  assert.equal(n, 2);
  t = 2050; // inside failTtl: no retry yet
  await cat.models(a, '/x');
  assert.equal(n, 2);
  t = 2200; // failTtl over: retried (and succeeds)
  await cat.models(a, '/x');
  await cat.refresh(a, '/x');
  assert.equal(n, 3);
});

test('model catalog.ensure: an unknown id triggers one rate-limited live re-probe', async () => {
  let n = 0;
  let t = 0;
  const cat = createModelCatalog({ run: async () => ({ stdout: '' }), orcaModels: async () => (++n, [{ agent: 'claude', models: [{ id: n > 1 ? 'claude-new' : 'claude-old' }] }]), now: () => t });
  const a = { id: 'claude', command: 'claude' };
  await cat.models(a, '/x', { waitMs: 500 });
  assert.equal(n, 1);
  await cat.ensure(a, '/x', 'default');
  await cat.ensure(a, '/x', 'claude-old');
  assert.equal(n, 1, 'known ids never probe');
  await cat.ensure(a, '/x', 'claude-new');
  assert.equal(n, 1, 'rate limited: just probed');
  t = 60_000;
  await cat.ensure(a, '/x', 'claude-new');
  assert.equal(n, 2);
  assert.ok(cat.known(a).includes('claude-new'));
  await cat.ensure(a, '/x', 'claude-nope'); // still unknown -> stays unknown (sessionCommand rejects it)
  assert.ok(!cat.known(a).includes('claude-nope'));
});

test('sessionCommand accepts "default" or a discovered model for an installed provider and still blocks injection', () => {
  const agy = { ...config.agents.find((a) => a.id === 'antigravity'), command: 'agy' };
  const known = ['default', 'gemini-4-neon'];
  assert.equal(sessionCommand(agy, 'gemini-4-neon', known), 'agy --model gemini-4-neon');
  assert.equal(sessionCommand(agy, 'default', known), 'agy');
  assert.equal(sessionCommand(agy, 'default'), 'agy', 'default needs no discovery at all');
  for (const evil of ['x; calc', 'a && b', '$(calc)', '`id`', 'a b', 'm|n', '-rf', '../x', 'claude-sonnet-4-6[1m]', '', undefined, null, 42, 'a'.repeat(200)]) {
    assert.throws(() => sessionCommand(agy, evil, [...known, evil].filter((x) => typeof x === 'string')), /bad session request/, String(evil));
  }
  // safe-looking but never reported by this PC
  assert.throws(() => sessionCommand(agy, 'gemini-9-unknown', known), /unknown model/);
  assert.throws(() => sessionCommand(agy, 'gemini-2.5-pro'), /unknown model/, 'no static fallback list');
  // the resolved command (alias that was actually found) is what gets launched
  assert.equal(sessionCommand({ ...agy, command: 'antigravity' }, 'gemini-4-neon', known), 'antigravity --model gemini-4-neon');
});

test('config.json has no hard-coded model lists; modelsCommand / aliases / stub filters pass validation', () => {
  validateAgents(config.agents);
  assert.ok(config.agents.every((a) => a.models === undefined), 'models are discovered on the host PC, not configured');
  assert.doesNotMatch(readFileSync(new URL('../bridge/config.json', import.meta.url), 'utf8'), /gemini-\d|"opus"|"sonnet"|"haiku"|gpt-\d/);
  assert.throws(() => validateAgents([{ id: 'a', command: 'a', aliases: ['x y'] }]), /bad aliases/);
  assert.throws(() => validateAgents([{ id: 'a', command: 'a', modelsCommand: ['models; calc'] }]), /bad modelsCommand/);
  assert.throws(() => validateAgents([{ id: 'a', command: 'a', models: ['m; x'] }]), /bad model list/);
  assert.equal(config.agents.find((a) => a.id === 'antigravity').modelsCommand[0], 'models');
});

// ---- Languages (bridge side) ----
test('config replies / prompts are localized in every supported language', () => {
  const langs = ['en', 'ja', 'ko', 'zh', 'es', 'fr', 'de'];
  for (const item of [...config.replies, ...config.prompts]) {
    for (const l of langs) {
      assert.equal(typeof item.label[l], 'string', `label ${l}`);
      assert.equal(typeof item.text[l], 'string', `text ${l}`);
    }
  }
});

test('bridge messages exist for every supported language with identical keys', () => {
  const src = readFileSync(new URL('../bridge/server.mjs', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('const L = {'), src.indexOf('const langOf'));
  const keys = (l) => [...block.slice(block.indexOf(`  ${l}: {`), block.indexOf('\n  },', block.indexOf(`  ${l}: {`))).matchAll(/\b(\w+): ['"]/g)].map((m) => m[1]).sort();
  const en = keys('en');
  assert.ok(en.length >= 9);
  for (const l of ['ja', 'ko', 'zh', 'es', 'fr', 'de']) assert.deepEqual(keys(l), en, l);
});

test('no personal paths, users or addresses in the shipped config and provider code', () => {
  const src = [readFileSync(new URL('../bridge/config.json', import.meta.url), 'utf8'), readFileSync(new URL('../bridge/providers.mjs', import.meta.url), 'utf8'), readFileSync(new URL('../bridge/platform.mjs', import.meta.url), 'utf8')].join('\n');
  assert.doesNotMatch(src, /Users[\\/][A-Za-z0-9_.-]+[\\/]/);
  assert.doesNotMatch(src, /\b(?:\d{1,3}\.){3}\d{1,3}\b/);
});

// ---- Individual unhide, hidden-including list and custom session order ----
import * as order from '../bridge/order.mjs';

const T1 = 'term_11111111-1111-1111-1111-111111111111';
const T2 = 'term_22222222-2222-2222-2222-222222222222';
const T3 = 'term_33333333-3333-3333-3333-333333333333';
const mk = (...hs) => hs.map((handle) => ({ handle, title: handle.slice(0, 7), agent: 'claude', state: 'idle' }));

test('unhide restores exactly one hidden session; hiddenThreads lists live and stale hidden ones', () => {
  hidden.setHiddenFile(join(mkdtempSync(join(tmpdir(), 'even-orca-hidden-')), 'hidden.json'));
  const live = mk(T1, T2, T3);
  hidden.hide(T1, 'one');
  hidden.hide(T2, 'two');
  hidden.hide('term_99999999-9999-9999-9999-999999999999', 'gone'); // no longer exists in Orca
  assert.deepEqual(hidden.withoutHidden(live).map((t) => t.handle), [T3]);
  const h = hidden.hiddenThreads(live);
  assert.deepEqual(h.map((t) => t.handle).sort(), [T1, T2, 'term_99999999-9999-9999-9999-999999999999'].sort());
  assert.ok(h.every((t) => t.hidden === true));
  assert.equal(h.find((t) => t.stale).title, 'gone');
  assert.equal(h.find((t) => t.handle === T1).agent, 'claude'); // live info is kept
  // unhide ONE (sloppy handle form accepted); the others stay hidden
  hidden.unhide(` "${T1}"\r\n`);
  assert.deepEqual(hidden.withoutHidden(live).map((t) => t.handle), [T1, T3]);
  assert.equal(hidden.listHidden().length, 2);
  assert.throws(() => hidden.unhide('nope'), /bad handle/);
  hidden.unhide(T1); // unhiding something that is not hidden is a no-op
  assert.equal(hidden.listHidden().length, 2);
});

test('custom order: ordered handles first, new sessions follow in default order', () => {
  order.setOrderFile(join(mkdtempSync(join(tmpdir(), 'even-orca-order-')), 'order.json'));
  const live = mk(T1, T2, T3);
  assert.deepEqual(order.applyOrder(live).map((t) => t.handle), [T1, T2, T3]); // no file = default order
  order.setOrder([T3, T1]);
  assert.deepEqual(order.applyOrder(live).map((t) => t.handle), [T3, T1, T2]);
  // a stale handle in the order file is ignored; a brand new session goes last
  order.setOrder([T2, 'term_99999999-9999-9999-9999-999999999999', T3]);
  assert.deepEqual(order.applyOrder(mk(T1, T3, T2)).map((t) => t.handle), [T2, T3, T1]);
});

test('moved/move: up and down swap neighbours, ends are no-ops, result is persisted', () => {
  assert.deepEqual(order.moved(['a', 'b', 'c'], 'c', 'up'), ['a', 'c', 'b']);
  assert.deepEqual(order.moved(['a', 'b', 'c'], 'a', 'down'), ['b', 'a', 'c']);
  assert.deepEqual(order.moved(['a', 'b', 'c'], 'a', 'up'), ['a', 'b', 'c']);
  assert.deepEqual(order.moved(['a', 'b', 'c'], 'c', 'down'), ['a', 'b', 'c']);
  assert.deepEqual(order.moved(['a', 'b', 'c'], 'zz', 'down'), ['a', 'b', 'c']);

  const file = join(mkdtempSync(join(tmpdir(), 'even-orca-order-')), 'order.json');
  order.setOrderFile(file);
  const live = mk(T1, T2, T3);
  let r = order.move(order.applyOrder(live), T3, 'up'); // default order T1,T2,T3 -> T1,T3,T2
  assert.deepEqual([r.position, r.total], [2, 3]);
  assert.deepEqual(order.applyOrder(live).map((t) => t.handle), [T1, T3, T2]);
  r = order.move(order.applyOrder(live), T3, 'up');
  assert.deepEqual(order.applyOrder(live).map((t) => t.handle), [T3, T1, T2]);
  r = order.move(order.applyOrder(live), T3, 'up'); // already first
  assert.equal(r.position, 1);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).order, [T3, T1, T2]);
  assert.throws(() => order.move(live, T1, 'sideways'), /bad direction/);
  assert.throws(() => order.move(live, 'term_99999999-9999-9999-9999-999999999999', 'up'), /unknown session/);
  assert.throws(() => order.move(live, '--x', 'up'), /bad handle/);
});

test('order keeps the place of hidden sessions so a restored session returns where it was', () => {
  order.setOrderFile(join(mkdtempSync(join(tmpdir(), 'even-orca-order-')), 'order.json'));
  hidden.setHiddenFile(join(mkdtempSync(join(tmpdir(), 'even-orca-hidden-')), 'hidden.json'));
  const live = mk(T1, T2, T3);
  order.setOrder([T2, T1, T3]);
  hidden.hide(T2, 'two');
  const visible = order.applyOrder(hidden.withoutHidden(live));
  assert.deepEqual(visible.map((t) => t.handle), [T1, T3]);
  order.move(visible, T3, 'up'); // visible order becomes T3, T1 (T2 not visible)
  hidden.unhide(T2);
  assert.deepEqual(order.applyOrder(hidden.withoutHidden(live)).map((t) => t.handle), [T3, T1, T2]);
  order.forget(T3);
  assert.deepEqual(order.loadOrder(), [T1, T2]);
  order.resetOrder();
  assert.deepEqual(order.applyOrder(live).map((t) => t.handle), [T1, T2, T3]);
});

test('order file: corrupt content is ignored, handles are validated, files stay git-ignored', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'even-orca-order-')), 'order.json');
  order.setOrderFile(file);
  writeFileSync(file, '{not json');
  assert.deepEqual(order.loadOrder(), []);
  assert.throws(() => order.setOrder(['chat:../x']), /bad (chat )?handle/);
  order.setOrder([T1, T1, T2]); // duplicates collapse
  assert.deepEqual(order.loadOrder(), [T1, T2]);
  const ignore = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');
  assert.ok(/^bridge\/order\.json$/m.test(ignore) && /^bridge\/hidden\.json$/m.test(ignore));
});

// ---- POST /api/session input validation (real bridge process on a random loopback port; every request below is rejected before anything is launched) ----
test('bridge: /api/session rejects bad input with specific 400s and /api/providers lists only installed CLIs', async () => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('node:net');
  const port = await new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const token = 'test-' + Math.random().toString(36).slice(2);
  const child = spawn(process.execPath, [(await import('node:url')).fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EHO_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  try {
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('bridge did not start')), 15000);
      child.stdout.on('data', (d) => /listening/.test(String(d)) && (clearTimeout(t), res()));
      child.on('exit', () => rej(new Error('bridge exited')));
    });
    const call = async (method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    };
    const post = (b) => call('POST', '/api/session', { workspaceId: 'ws', agent: 'claude', model: 'default', prompt: 0, ...b });
    const cases = [
      [{ agent: 'nope' }, /unknown agent/],
      [{ agent: undefined }, /unknown agent/],
      [{ prompt: 99 }, /unknown prompt|not installed/],
      [{ prompt: 'x' }, /unknown prompt|not installed/],
      // free-text first prompt (promptText) is validated before anything is launched
      [{ prompt: undefined, promptText: 123 }, /promptText must be a string/],
      [{ prompt: undefined, promptText: { x: 1 } }, /promptText must be a string/],
      [{ prompt: undefined, promptText: 'a'.repeat(2001) }, /promptText is too long/],
      [{ prompt: 0, promptText: 'hello' }, /either prompt or promptText/],
      [{ model: 'x; calc' }, /invalid model|not installed/],
      [{ model: 'no-such-model' }, /unknown model|not installed/],
      [{ workspaceId: '' }, /missing workspace|not installed/],
    ];
    for (const [over, re] of cases) {
      const r = await post(over);
      assert.equal(r.status, 400, JSON.stringify(over));
      assert.match(r.json.error, re, JSON.stringify(over));
    }
    const p = await call('GET', '/api/providers');
    assert.equal(p.status, 200);
    assert.ok(Array.isArray(p.json));
    // every returned provider is a configured agent, has models and a note string; nothing "usage unknown" noise
    for (const x of p.json) {
      assert.ok(config.agents.some((a) => a.id === x.id));
      assert.ok(x.models[0] === 'default' && typeof x.note === 'string' && !/unknown/.test(x.note));
    }
    // the VS Code copilot shim is never reported as an installed Copilot CLI
    const copilotPath = (await import('../bridge/platform.mjs')).whichAll('copilot');
    if (copilotPath.length && copilotPath.every((x) => /copilot-shim/i.test(x))) assert.ok(!p.json.some((x) => x.id === 'copilot'));
  } finally {
    child.kill();
  }
});

// ---- Free-text first prompt for + New Session (spoken on the G2) ----
import { cleanPromptText, MAX_PROMPT_CHARS, startSession } from '../bridge/orca.mjs';

test('cleanPromptText: strings only, control characters and newlines become spaces, length-limited, empty = no prompt', () => {
  assert.equal(cleanPromptText(undefined), null);
  assert.equal(cleanPromptText(null), null);
  assert.equal(cleanPromptText(''), null);
  assert.equal(cleanPromptText('  \n\t '), null);
  assert.equal(cleanPromptText('  ログイン画面を作って  '), 'ログイン画面を作って');
  assert.equal(cleanPromptText('line1\r\nline2\u001b[2Jline3\u0000x\u2028y'), 'line1 line2 [2Jline3 x y');
  assert.equal(cleanPromptText('a'.repeat(MAX_PROMPT_CHARS)).length, MAX_PROMPT_CHARS);
  for (const bad of [123, true, {}, [], ['x']]) assert.throws(() => cleanPromptText(bad), (e) => e.status === 400 && /must be a string/.test(e.message), String(bad));
  assert.throws(() => cleanPromptText('a'.repeat(MAX_PROMPT_CHARS + 1)), (e) => e.status === 400 && /too long/.test(e.message));
});

test('sendToThread on a terminal passes the text as ONE argv entry --text=<text> (a leading dash is not a flag, no shell)', async () => {
  const calls = mockOrca(() => ({}));
  const evil = '--rm -rf $(calc) "; & | x';
  await sendToThread('term_12345678-aaaa', evil, true);
  assert.deepEqual(calls[0], ['terminal', 'send', '--terminal', 'term_12345678-aaaa', `--text=${evil}`, '--enter', '--json']);
});

test('startSession creates the terminal, waits for the TUI, then sends the cleaned first prompt', async () => {
  const calls = mockOrca((args) => {
    if (args[1] === 'create') return { terminal: { handle: 'term_12345678-bbbb' } };
    if (args[1] === 'wait') return { wait: { satisfied: true } };
    if (args[1] === 'read') return { terminal: { tail: ['> '] } };
    return {};
  });
  const r = await startSession({ workspaceId: 'ws1', command: 'claude', prompt: ' -fix the\nbug\u001b ' });
  assert.deepEqual(r, { handle: 'term_12345678-bbbb', sent: true });
  assert.deepEqual(calls.map((c) => c.slice(0, 2).join(' ')), ['terminal create', 'terminal wait', 'terminal read', 'terminal send']);
  assert.deepEqual(calls[3], ['terminal', 'send', '--terminal', 'term_12345678-bbbb', '--text=-fix the bug', '--enter', '--json']);
});

test('startSession: no prompt = just create; an invalid prompt is rejected BEFORE a terminal is created', async () => {
  let calls = mockOrca(() => ({ terminal: { handle: 'term_12345678-cccc' } }));
  assert.deepEqual(await startSession({ workspaceId: 'ws1', command: 'claude', prompt: '' }), { handle: 'term_12345678-cccc', sent: false });
  assert.equal(calls.length, 1);
  calls = mockOrca(() => ({ terminal: { handle: 'term_x' } }));
  await assert.rejects(startSession({ workspaceId: 'ws1', command: 'claude', prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }), /too long/);
  assert.equal(calls.length, 0);
});
