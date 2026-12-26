// Screen cleaning (dividers, Antigravity chrome), `orca agent launch` for + New Session, and windowsHide on every orca CLI call.
// The orca CLI is mocked (setExec): nothing real is read, launched or sent. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanScreen, isRule, antigravityAnswersOnly, readThread, startSession, launchHandle, canLaunch, resetLaunchable, setExec } from '../bridge/orca.mjs';

const SID = '0faae989-04d4-4a16-b9a5-cf11234f449e';
const TERM = 'term_700a5e06-7abc-42b1-a3c6-0e0f96fa5070';

// `orca terminal read --screen` of a real Antigravity session (term_700a5e06...), line for line
const AGY = [
  '  네, 맞습니다! orca CLI로 실시간 확인 결과 현재 세션이 Orca에 정상',
  '  등록되어 보이고 있습니다.',
  '  • Repo / Workspace: sap-pulse-g2 / feat/hana-monitoring',
  '  • Agent / Kind: antigravity (terminal)',
  '  • State: working',
  '  • Title: Hi.',
  '  • Orca Session ID: 8cbf7a57-15c8-45fd-9a8e-792686d73df6',
  '────────────────────────────────────────────────────────────',
  '> 근데 오르카에서 지금 안 보이는데?',
  '○ Thought for 17.0s (Examining Terminal Data)',
  '● Explored 1 file (output.txt)',
  '● Ran (orca worktree list --json) (ctrl+o to expand)',
  '▸ Thought for 20s, 2.0k tokens',
  '  Orca 런타임(pid 5696, v1.4.323)에는 현재 세션이 아래 위치로 잡혀',
  '  있습니다.',
  '  • 워크트리: sap-pulse-g2 → feat/hana-monitoring (in-progress,',
  '  보관 안 됨)',
  '  • 탭 이름 (터미널 제목): UCRT64:/c/Users/me/sap-pulse-g2',
  '  • 종류: chat이 아닌 terminal 세션 (같은 워크트리에 탭이 3개',
  '  있습니다: sap-pulse-g2, Claude Code, UCRT64:/c/Users/me/sap-',
  '  pulse-g2)',
  '  • 에이전트 목록 표기: antigravity / 제목 Hi. / 상태 working',
  '  (lastAssistantMessage: null)',
  '  혹시 지금 오르카의 어느 화면에서 안 보이시는 건가요?',
  '  (예: 왼쪽 사이드바 워크트리 목록, 채팅/AI Vault 목록, 다른',
  '  워크스페이스, 또는 Orca 모바일 앱 등) 알려주시면 원인을 바로',
  '  확인해 드리겠습니다.',
  '──────────────────────────────────────────────────────────────────────',
  '>',
  '──────────────────────────────────────────────────────────────────────',
  '? for shortcuts                                   auto · Gemini 4 Neon',
];

test('isRule: box-drawing rules and long -_= runs are dividers; ordinary text is not', () => {
  for (const l of ['────────────', '  ━━━━━━━━━━  ', '═══════════', '╌╌╌╌╌╌╌╌', '┄┄┄┄┄┄┄┄┄', '----------------', '________________', '==============']) assert.ok(isRule(l), l);
  for (const l of ['', '---', '- item', '> ─────', '──── title ────', 'a ─────────── b', '> 근데 오르카에서', '● Ran']) assert.ok(!isRule(l), l);
});

test('cleanScreen removes dividers between turns and never glues a divider to the next line', () => {
  const rule = '─'.repeat(60);
  const out = cleanScreen(['answer one', rule, '> next question', 'answer two', rule, '>', rule, 'status']);
  assert.ok(!/[─━═]/.test(out), out);
  assert.equal(out, 'answer one\n\n> next question\nanswer two');
  // the previous behaviour: a full-width divider was unwrapped into the following line
  assert.equal(cleanScreen(['x'.repeat(60), rule, '> hi']), 'x'.repeat(60) + '\n\n> hi');
  // ASCII rules too
  assert.equal(cleanScreen(['a', '-'.repeat(40), 'b']), 'a\n\nb');
});

test('cleanScreen: a full-width line is not glued to the next bullet / numbered / quoted line, but wrapped text is still joined', () => {
  const full = '  • ' + 'a'.repeat(60);
  assert.equal(cleanScreen([full, '  • next', '  1. one', '> q']), ['• ' + 'a'.repeat(60), '• next', '1. one', '> q'].join('\n'));
  assert.equal(cleanScreen(['  ' + 'a'.repeat(62), '  bc', 'x']), 'a'.repeat(62) + 'bc\nx');
});

test('cleanScreen still drops the input box at the bottom (Claude Code layout) and keeps the body', () => {
  const rule = '─'.repeat(80);
  assert.equal(cleanScreen(['body line', '', rule, '❯ ', rule, '  ? for shortcuts']), 'body line');
  assert.equal(cleanScreen(['hello', '', '']), 'hello');
});

test('Antigravity: real screen -> only the conversation (no dividers, thought/tool lines, empty prompt, status line)', () => {
  const out = cleanScreen(antigravityAnswersOnly(AGY));
  assert.ok(!/[─━═]/.test(out), out);
  for (const chrome of ['Thought for', 'Explored', 'ctrl+o', 'for shortcuts', 'Gemini 4 Neon']) assert.ok(!out.includes(chrome), `${chrome}:\n${out}`);
  assert.ok(!/^>$/m.test(out), 'empty prompt line must be gone');
  assert.ok(out.includes('> 근데 오르카에서 지금 안 보이는데?'), out);
  assert.ok(!out.includes('────>'), out);
  assert.ok(out.includes('Orca Session ID: 8cbf7a57-15c8-45fd-9a8e-792686d73df6'), out); // the earlier answer is kept
  assert.ok(out.includes('혹시 지금 오르카의 어느 화면에서 안 보이시는 건가요?'), out);
  // the user prompt is its own paragraph, not glued to the answer before/after it
  const lines = out.split('\n');
  const i = lines.indexOf('> 근데 오르카에서 지금 안 보이는데?');
  assert.ok(i > 0 && lines[i - 1] === '' && lines[i + 1] === '', JSON.stringify(lines.slice(i - 1, i + 2)));
});

test('Antigravity: with a single divider visible (input box cut off the top) the chrome is still dropped', () => {
  const out = cleanScreen(antigravityAnswersOnly(['  answer', '─'.repeat(70), '>', '? for shortcuts      auto · Gemini']));
  assert.equal(out, 'answer');
});

function mockOrca(respond) {
  const calls = [];
  const opts = [];
  setExec(async (_bin, args, o) => {
    calls.push(args);
    opts.push(o);
    return { stdout: JSON.stringify({ ok: true, result: respond(args) }) };
  });
  return { calls, opts };
}

test('readThread on an antigravity terminal returns the cleaned conversation', async () => {
  mockOrca((args) => (args[1] === 'show' ? { terminal: { agentIdentity: 'antigravity' } } : { terminal: { tail: AGY } }));
  const out = await readThread(TERM);
  assert.ok(out.includes('> 근데 오르카에서 지금 안 보이는데?') && !/[─]/.test(out) && !out.includes('Thought for'), out);
});

test('every orca CLI call is made with windowsHide: true (no console window flashes on Windows)', async () => {
  const { opts } = mockOrca(() => ({ terminals: [], agents: [] }));
  await readThread(`chat:${SID}`).catch(() => {});
  await canLaunch('claude');
  assert.ok(opts.length >= 2);
  for (const o of opts) assert.equal(o.windowsHide, true);
});

// ---- + New Session via `orca agent launch` ----
test('launchHandle: chat (structured) -> chat:<id>, terminal -> term_..., anything else throws', () => {
  assert.equal(launchHandle({ outcome: { kind: 'structured', sessionId: SID, handle: 'x' } }), `chat:${SID}`);
  assert.equal(launchHandle({ outcome: { kind: 'terminal', handle: TERM, paneKey: 'p' } }), TERM);
  assert.equal(launchHandle({ launch: { outcome: { kind: 'structured', sessionId: SID } } }), `chat:${SID}`);
  assert.throws(() => launchHandle({}), /no session handle/);
  assert.throws(() => launchHandle({ outcome: { kind: 'terminal', handle: 'evil handle' } }), /no session handle/);
});

test('startSession via agent launch: follows the Chat|CLI setting (no --surface), passes worktree/model/prompt, returns chat:<id>', async () => {
  const { calls } = mockOrca(() => ({ outcome: { kind: 'structured', sessionId: SID }, worktreeId: 'w' }));
  const r = await startSession({ workspaceId: 'repo1::C:/p/x', command: 'agy', orcaAgent: 'antigravity', model: 'gemini-x', prompt: ' -fix\nit ' });
  assert.deepEqual(r, { handle: `chat:${SID}`, sent: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['agent', 'launch', '--agent', 'antigravity', '--worktree', 'id:repo1::C:/p/x', '--model', 'gemini-x', '--prompt=-fix it', '--json']);
  assert.ok(!calls[0].includes('--surface'));
});

test('startSession via agent launch: default model passes no --model, folder workspaces use folder:<id>, no prompt = sent:false', async () => {
  const { calls } = mockOrca(() => ({ outcome: { kind: 'terminal', handle: TERM } }));
  const r = await startSession({ workspaceId: 'folder:abc', command: 'claude', orcaAgent: 'claude', model: 'default', prompt: '' });
  assert.deepEqual(r, { handle: TERM, sent: false });
  assert.deepEqual(calls[0], ['agent', 'launch', '--agent', 'claude', '--worktree', 'folder:abc', '--json']);
});

test('startSession via agent launch: if Orca did not deliver the prompt it is sent afterwards (chat: agent send)', async () => {
  const { calls } = mockOrca((args) => (args[1] === 'launch' ? { outcome: { kind: 'structured', sessionId: SID }, prompt: { outcome: 'not-delivered' } } : {}));
  const r = await startSession({ workspaceId: 'ws', command: 'claude', orcaAgent: 'claude', prompt: 'hello' });
  assert.deepEqual(r, { handle: `chat:${SID}`, sent: true });
  assert.deepEqual(calls[1], ['agent', 'send', '--id', `orca_session_id:${SID}`, '--text=hello', '--json']);
});

test('startSession: an invalid prompt is rejected before anything is launched', async () => {
  const { calls } = mockOrca(() => ({}));
  await assert.rejects(startSession({ workspaceId: 'ws', command: 'claude', orcaAgent: 'claude', prompt: 'x'.repeat(5000) }), /too long/);
  assert.equal(calls.length, 0);
});

test('startSession without an Orca-launchable agent falls back to a focused terminal running the CLI command', async () => {
  const { calls } = mockOrca(() => ({ terminal: { handle: TERM } }));
  const r = await startSession({ workspaceId: 'ws', command: 'gemini --model m', prompt: '' });
  assert.deepEqual(r, { handle: TERM, sent: false });
  assert.deepEqual(calls[0], ['terminal', 'create', '--worktree', 'id:ws', '--command', 'gemini --model m', '--focus', '--json']);
});

test('canLaunch uses `orca agent installed` (cached) and is false when the lookup fails', async () => {
  resetLaunchable();
  const { calls } = mockOrca(() => ({ agents: [{ id: 'claude' }, { id: 'antigravity' }] }));
  assert.equal(await canLaunch('antigravity'), true);
  assert.equal(await canLaunch('gemini'), false);
  assert.equal(calls.length, 1);
  resetLaunchable();
  setExec(async () => { throw new Error('orca down'); });
  assert.equal(await canLaunch('claude'), false);
  resetLaunchable();
});
