// A new chat in any folder: the page's client for the engine's folder picker and Add project routes.
import assert from 'node:assert/strict';
import test from 'node:test';

const { addProject, createProject, NotGitFolder, pickFolder, projectDefaults } = await import('../src/projects-api.ts');

function recording(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: string[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
    const answer = answers[url] ?? { status: 404, body: {} };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}

test("the Mac's folder picker: a path, or null when cancelled", async () => {
  let net = recording({ '/api/folders/pick': { body: { ok: true, path: '/Users/someone/code/site' } } });
  assert.equal(await pickFolder('/Users/someone/code', net.fetcher), '/Users/someone/code/site');
  assert.deepEqual(net.calls, ['POST /api/folders/pick {"start":"/Users/someone/code"}']);
  net = recording({ '/api/folders/pick': { body: { ok: false, cancelled: true } } });
  assert.equal(await pickFolder(null, net.fetcher), null);
});

test('add a project: the workspace to start in; Orca\'s "Not a valid git repository" is its own error', async () => {
  let net = recording({ '/api/projects/add': { body: { ok: true, worktreeId: 'r2::/x/site', name: 'site', path: '/x/site', added: 'project' } } });
  assert.deepEqual(await addProject({ folder: '/x/site' }, net.fetcher), { worktreeId: 'r2::/x/site', name: 'site', path: '/x/site', added: 'project' });
  assert.deepEqual(net.calls, ['POST /api/projects/add {"folder":"/x/site"}']);
  net = recording({ '/api/projects/add': { body: { ok: true, worktreeId: 'codex~/x/site', name: 'site', path: '/x/site', added: 'folder' } } });
  await addProject({ folder: '/x/site', kind: 'folder', app: 'codex' }, net.fetcher);
  assert.deepEqual(net.calls, ['POST /api/projects/add {"folder":"/x/site","kind":"folder","app":"codex"}']);
  net = recording({ '/api/projects/add': { status: 409, body: { ok: false, notGit: true, folder: '/x/plain', error: 'Not a valid git repository: /x/plain' } } });
  const asked = await addProject({ folder: '/x/plain' }, net.fetcher).catch((error: unknown) => error);
  assert.ok(asked instanceof NotGitFolder);
  assert.equal((asked as InstanceType<typeof NotGitFolder>).folder, '/x/plain');
  net = recording({ '/api/projects/add': { status: 503, body: { ok: false, error: 'Path does not exist: /nope' } } });
  await assert.rejects(addProject({ folder: '/nope' }, net.fetcher), /^Error: Path does not exist: \/nope$/);
});

test('create a project, and where it goes by default', async () => {
  const net = recording({
    '/api/projects/create': { body: { ok: true, worktreeId: 'r3::/p/my-project', name: 'my-project', path: '/p/my-project', added: 'project' } },
    '/api/projects/defaults': { body: { parent: '/Users/someone/orca/projects' } },
  });
  assert.equal((await createProject({ name: 'my-project', parent: '/p' }, net.fetcher)).worktreeId, 'r3::/p/my-project');
  assert.deepEqual(await projectDefaults(net.fetcher), { parent: '/Users/someone/orca/projects' });
  assert.deepEqual(net.calls, ['POST /api/projects/create {"name":"my-project","parent":"/p"}', 'GET /api/projects/defaults']);
});
