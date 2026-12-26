// Workspace creation from the phone page: bridge side. The orca CLI is mocked (setExec) - nothing real is created or registered.
// Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setExec, listRepos, listWorkspaces, createWorktree, addFolder, validWorkspaceName } from '../bridge/orca.mjs';

// Fake `orca`: `handler(args)` gets argv without the trailing --json and returns the CLI's result object
function mockOrca(handler) {
  const calls = [];
  setExec(async (_bin, args) => {
    const a = args.slice(0, -1);
    assert.equal(args.at(-1), '--json');
    calls.push(a);
    return { stdout: JSON.stringify({ ok: true, result: handler(a) }) };
  });
  return calls;
}

const REPO_GIT = { id: 'repo-git-1', displayName: 'sap-app', path: 'C:/work/sap-app', kind: 'git' };
const REPO_DIR = { id: 'repo-dir-1', displayName: 'notes', path: 'C:/work/notes', kind: 'folder' };

test('validWorkspaceName: safe characters only', () => {
  for (const ok of ['a', 'feat-x', 'fix_1.2', 'A1', 'x'.repeat(64)]) assert.ok(validWorkspaceName(ok), ok);
  for (const bad of ['', ' ', '-x', '.x', '_x', 'a b', 'a/b', 'a\\b', 'a..b', 'x.', 'x.lock', 'x'.repeat(65), 'a;rm', '$(calc)', 'a\nb', 'nul', 'CON', 'com1.txt', 'ü', null, undefined, 5, {}, ['a']]) {
    assert.ok(!validWorkspaceName(bad), JSON.stringify(bad));
  }
});

test('listRepos maps `orca repo list` to {id,name,path,kind}', async () => {
  mockOrca(() => ({ repos: [REPO_GIT, REPO_DIR, { id: 'r3', path: 'D:/x/legacy' }] }));
  assert.deepEqual(await listRepos(), [
    { id: 'repo-git-1', name: 'sap-app', path: 'C:/work/sap-app', kind: 'git' },
    { id: 'repo-dir-1', name: 'notes', path: 'C:/work/notes', kind: 'folder' },
    { id: 'r3', name: 'legacy', path: 'D:/x/legacy', kind: 'git' },
  ]);
});

test('createWorktree: exact argv (no shell, --no-parent, --setup skip, --repo id:<id>) and the new workspace id is returned', async () => {
  const calls = mockOrca((a) =>
    a[0] === 'repo'
      ? { repos: [REPO_GIT, REPO_DIR] }
      : { worktree: { id: 'repo-git-1::C:/orca/workspaces/sap-app/feat-x', path: 'C:/orca/workspaces/sap-app/feat-x', displayName: 'feat-x' } },
  );
  const r = await createWorktree({ repoId: 'repo-git-1', name: 'feat-x' });
  assert.deepEqual(calls, [['repo', 'list'], ['worktree', 'create', '--repo', 'id:repo-git-1', '--name', 'feat-x', '--no-parent', '--setup', 'skip']]);
  assert.equal(r.id, 'repo-git-1::C:/orca/workspaces/sap-app/feat-x');
  assert.deepEqual(r.workspace, { id: r.id, name: 'feat-x:feat-x' });
});

test('createWorktree: a result without an id still succeeds (id null)', async () => {
  mockOrca((a) => (a[0] === 'repo' ? { repos: [REPO_GIT] } : {}));
  assert.deepEqual(await createWorktree({ repoId: 'repo-git-1', name: 'ok' }), { id: null, workspace: null });
});

test('createWorktree validation: bad name / unknown repo / folder project are rejected with 400 and nothing is created', async () => {
  const calls = mockOrca((a) => (a[0] === 'repo' ? { repos: [REPO_GIT, REPO_DIR] } : { worktree: { id: 'x' } }));
  const bad = (p, re) => assert.rejects(createWorktree(p), (e) => e.status === 400 && re.test(e.message), JSON.stringify(p));
  await bad({ repoId: 'repo-git-1', name: 'a b' }, /bad workspace name/);
  await bad({ repoId: 'repo-git-1', name: '--setup run' }, /bad workspace name/);
  await bad({ repoId: 'repo-git-1', name: '../evil' }, /bad workspace name/);
  await bad({ repoId: 'repo-git-1' }, /bad workspace name/);
  await bad({ name: 'ok' }, /missing repoId/);
  await bad({ repoId: 7, name: 'ok' }, /missing repoId/);
  await bad({ repoId: 'not-registered', name: 'ok' }, /unknown repo/);
  await bad({ repoId: 'path:C:/work/sap-app', name: 'ok' }, /unknown repo/); // only ids from `repo list`, never raw selectors
  await bad({ repoId: 'repo-dir-1', name: 'ok' }, /folder projects have no worktrees/);
  assert.ok(calls.every((c) => c[0] === 'repo' && c[1] === 'list'), 'only the read-only repo list ran');
});

test('addFolder validation: relative / missing / not a directory / bad kind are rejected before any orca call', async () => {
  const calls = mockOrca(() => ({ repos: [] }));
  const dir = mkdtempSync(join(tmpdir(), 'og-ws-'));
  const file = join(dir, 'f.txt');
  writeFileSync(file, 'x');
  try {
    const bad = (p, re) => assert.rejects(addFolder(p), (e) => e.status === 400 && re.test(e.message), JSON.stringify(p));
    await bad({ path: 'relative/dir' }, /absolute/);
    await bad({ path: '' }, /bad path/);
    await bad({ path: 5 }, /bad path/);
    await bad({ path: dir + '\u0000x' }, /bad path/);
    await bad({ path: join(dir, 'missing') }, /existing directory/);
    await bad({ path: file }, /existing directory/);
    await bad({ path: dir, kind: 'bare' }, /kind must be/);
    assert.equal(calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('addFolder (folder): `repo add --kind folder`, then the project main worktree <repoId>::<path> is the workspace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'og-ws-'));
  const key = dir.replace(/\\/g, '/');
  let added = false;
  const calls = mockOrca((a) => {
    if (a[0] === 'repo' && a[1] === 'list') return { repos: added ? [{ id: 'r-new', displayName: 'tmp', path: dir, kind: 'folder' }] : [] };
    if (a[0] === 'repo' && a[1] === 'add') {
      added = true;
      return { repo: { id: 'r-new', path: dir, kind: 'folder' } };
    }
    if (a[0] === 'worktree' && a[1] === 'list') return { worktrees: [{ id: `r-new::${key}`, path: key, isMainWorktree: true, displayName: 'tmp', isArchived: false }] };
    throw new Error('unexpected ' + a.join(' '));
  });
  try {
    const r = await addFolder({ path: dir, kind: 'folder' });
    assert.deepEqual(calls.map((c) => c.slice(0, 2).join(' ')), ['repo list', 'repo add', 'repo list', 'worktree list']);
    assert.deepEqual(calls[1], ['repo', 'add', '--path', dir, '--kind', 'folder']);
    assert.deepEqual(calls[3], ['worktree', 'list', '--repo', 'id:r-new']);
    assert.equal(r.id, `r-new::${key}`);
    assert.equal(r.repoId, 'r-new');
    assert.equal(r.existing, false);
    assert.equal(r.workspace.name, key.split('/').pop());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('addFolder: a path that is already registered is reused (no second `repo add`), and a project missing from worktree list gives id null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'og-ws-'));
  try {
    let calls = mockOrca((a) => {
      if (a[1] === 'list' && a[0] === 'repo') return { repos: [{ id: 'r1', displayName: 'x', path: dir.replace(/\\/g, '/') + '/', kind: 'folder' }] };
      return { worktrees: [{ id: `r1::${dir}`, path: dir, isMainWorktree: true, displayName: 'x' }] };
    });
    const r = await addFolder({ path: dir });
    assert.equal(r.existing, true);
    assert.ok(!calls.some((c) => c[1] === 'add'));
    calls = mockOrca((a) => (a[0] === 'repo' && a[1] === 'list' ? { repos: [{ id: 'r1', displayName: 'x', path: dir, kind: 'folder' }] } : { worktrees: [] }));
    assert.deepEqual((({ id, workspace }) => ({ id, workspace }))(await addFolder({ path: dir })), { id: null, workspace: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('listWorkspaces still returns {id,name} (main worktree = folder name, others folder:displayName) and skips archived', async () => {
  mockOrca(() => ({
    worktrees: [
      { id: 'r::C:/a/app', path: 'C:/a/app', isMainWorktree: true, displayName: 'main', isArchived: false },
      { id: 'r::C:/o/app/feat', path: 'C:/o/app/feat', isMainWorktree: false, displayName: 'feat', isArchived: false },
      { id: 'r::C:/o/app/old', path: 'C:/o/app/old', isMainWorktree: false, displayName: 'old', isArchived: true },
    ],
  }));
  assert.deepEqual(await listWorkspaces(), [
    { id: 'r::C:/a/app', name: 'app' },
    { id: 'r::C:/o/app/feat', name: 'feat:feat' },
  ]);
});

// ---- the real bridge process: auth + input validation. Every request below is rejected BEFORE the orca CLI is called ----
test('bridge: GET /api/repos and POST /api/workspaces/create need the token; bad input gets 400 with nothing created', async () => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('node:net');
  const { fileURLToPath } = await import('node:url');
  const port = await new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const token = 'test-' + Math.random().toString(36).slice(2);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))], {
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
    const raw = async (method, path, body, auth = true) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { ...(auth ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      return { status: r.status, json: await r.json() };
    };
    assert.equal((await raw('GET', '/api/repos', undefined, false)).status, 401);
    assert.equal((await raw('POST', '/api/workspaces/create', { mode: 'worktree', repoId: 'x', name: 'ok' }, false)).status, 401);
    const create = (b) => raw('POST', '/api/workspaces/create', b);
    const cases = [
      [{}, /mode must be/],
      [{ mode: 'shell', name: 'x' }, /mode must be/],
      [{ mode: 'worktree', repoId: 'x', name: 'bad name' }, /bad workspace name/],
      [{ mode: 'worktree', repoId: 'x', name: '--setup run' }, /bad workspace name/],
      [{ mode: 'worktree', repoId: 'x', name: 'a'.repeat(65) }, /bad workspace name/],
      [{ mode: 'folder', path: 'relative/path' }, /absolute/],
      [{ mode: 'folder', path: join(tmpdir(), 'og-definitely-missing-dir-xyz') }, /existing directory/],
      [{ mode: 'folder', path: tmpdir(), kind: 'weird' }, /kind must be/],
    ];
    for (const [b, re] of cases) {
      const r = await create(b);
      assert.equal(r.status, 400, JSON.stringify(b));
      assert.match(r.json.error, re, JSON.stringify(b));
    }
  } finally {
    child.kill();
  }
});
