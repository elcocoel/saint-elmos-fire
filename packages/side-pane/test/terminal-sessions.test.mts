// Manage sessions and Maximum running terminals (Settings › Terminal): the rows are Orca's row format over
// terminal.list, and the four changes are the user's own: an agent's call is refused, the page's press reaches Orca.
import test from 'node:test';
import assert from 'node:assert/strict';
import { surfaceActions } from '@elmo/surface/actions';
import { readTerminalSessions, registerTerminalSessionCommands, SESSION_COMMANDS } from '../src/terminal-sessions';

const W1 = 'repo-1::/srv/work/one';
const W2 = 'repo-1::/srv/work/two';
const lists: Record<string, unknown[]> = {
  [W1]: [{ handle: 'term_a', ptyId: `${W1}@@aaaa`, worktreeId: W1, connected: true }],
  [W2]: [{ handle: 'term_b', ptyId: `${W2}@@bbbb`, worktreeId: W2, connected: false }],
};

function fakeOrca() {
  const calls: { action: string; target?: { id?: string }; arguments: Record<string, unknown> }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url === '/api/tree') return Response.json({ projects: [{ workspaces: [{ id: W1 }, { id: W2 }, { id: 'x', unregistered: true }] }] });
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    const view = body.action === 'terminals.list' ? { terminals: lists[body.target.id] ?? [] }
      : body.action === 'terminals.severedStatus' ? { severed: { pid: 7, linuxStartTicks: '12', bootId: 'boot', liveSessionCount: 1 } }
        : body.action === 'terminals.restartSevered' ? { status: 'restarted', killedCount: 1 }
          : body.action === 'terminals.setLimit' ? { maxTerminals: body.arguments.maxTerminals, editable: true }
            : {};
    return Response.json({ ok: true, result: { view } });
  };
  return { calls, fetcher };
}

test('the rows are every workspace’s terminals, named and stated by Orca’s format', async () => {
  const { fetcher } = fakeOrca();
  const rows = await readTerminalSessions(fetcher);
  assert.deepEqual(rows.map((row) => [row.handle, row.workspace, row.state, row.sessionId]), [
    ['term_a', 'work/one', 'running', `${W1}@@aaaa`],
    ['term_b', 'work/two', 'exited', `${W2}@@bbbb`],
  ]);
});

test('an agent is refused all four; the page’s press sends Orca’s calls', async () => {
  const { calls, fetcher } = fakeOrca();
  const off = registerTerminalSessionCommands(fetcher);
  try {
    const asks: [string, Record<string, unknown>][] = [
      [SESSION_COMMANDS.kill, { handle: 'term_a' }],
      [SESSION_COMMANDS.killAll, {}],
      [SESSION_COMMANDS.restartDaemon, {}],
      [SESSION_COMMANDS.setLimit, { maxTerminals: 64, daemonNonce: 'n1' }],
    ];
    for (const [name, args] of asks) {
      const refused = await surfaceActions.execute({ operation: 'invoke', action: name, arguments: args });
      assert.equal(refused.code, 'user_only', `${name} is refused to an agent`);
    }
    assert.equal(calls.length, 0, 'nothing reached Orca for an agent');

    for (const [name, args] of asks) {
      const done = await surfaceActions.execute({ operation: 'invoke', action: name, arguments: args, origin: 'page' });
      assert.ok(done.ok, `${name} runs for the page: ${done.message}`);
    }
    const sent = calls.filter((call) => !['terminals.list', 'terminals.severedStatus'].includes(call.action))
      .map((call) => [call.action, call.target?.id ?? null, call.arguments]);
    assert.deepEqual(sent, [
      ['terminals.close', 'term_a', {}],
      ['terminals.closeAll', W1, {}],
      ['terminals.closeAll', W2, {}],
      ['terminals.restartSevered', null, { pid: 7, linuxStartTicks: '12', bootId: 'boot' }],
      ['terminals.setLimit', null, { maxTerminals: 64, daemonNonce: 'n1' }],
    ]);
  } finally {
    off();
  }
});
