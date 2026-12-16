// Marking Orca's agents read or clearing them changes Orca's own list on every device: the user's own. A press an agent
// makes (surface controls run it inside asAgent) is refused by orca.agentActivity and sends nothing; the user's own
// press sends Orca's method and params, as its paired clients send them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { asAgent } from '@elmo/surface/commands';
import { AGENT_ACTIVITY_USER_ONLY, SIDEBAR_SETTINGS_USER_ONLY, writeAgentActivity, writeSidebarSettings }
  from '@elmo/orca-client/orca-sidebar-writes';

const recorder = () => {
  const sent: string[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  return { sent, fetcher };
};

test("an agent's press of Mark all read or Clear is refused in the command's words and sends nothing", async () => {
  const { sent, fetcher } = recorder();
  await assert.rejects(asAgent(() => writeAgentActivity({ method: 'setRead', paneKeys: ['t1:p1'], read: true }, fetcher)),
    (error: unknown) => (error as Error).message === AGENT_ACTIVITY_USER_ONLY);
  await assert.rejects(asAgent(() => writeAgentActivity({ method: 'clear', paneKeys: ['t1:p1'] }, fetcher)),
    (error: unknown) => (error as Error).message === AGENT_ACTIVITY_USER_ONLY);
  assert.deepEqual(sent, []);
});

test("the user's own press sends Orca's read and clear to the engine", async () => {
  const { sent, fetcher } = recorder();
  await writeAgentActivity({ method: 'setRead', paneKeys: ['t1:p1'], read: true, upToTimestamp: 1700 }, fetcher);
  await writeAgentActivity({ method: 'clear', paneKeys: ['t1:p1', 't2:p2'] }, fetcher);
  await writeAgentActivity({ method: 'clear', paneKeys: [] }, fetcher); // nothing to clear: nothing sent
  assert.deepEqual(sent, [
    'POST /api/orca/sidebar/agent-activity {"method":"setRead","paneKeys":["t1:p1"],"read":true,"upToTimestamp":1700}',
    'POST /api/orca/sidebar/agent-activity {"method":"clear","paneKeys":["t1:p1","t2:p2"]}',
  ]);
});

test("an agent's change to Orca's Workspace options is refused in the command's words and sends nothing", async () => {
  const { sent, fetcher } = recorder();
  await assert.rejects(asAgent(() => writeSidebarSettings({ ui: { hideDetachedHeadWorkspaces: true } }, fetcher)),
    (error: unknown) => (error as Error).message === SIDEBAR_SETTINGS_USER_ONLY);
  await assert.rejects(asAgent(() => writeSidebarSettings({ settings: { compactWorktreeCards: true } }, fetcher)),
    (error: unknown) => (error as Error).message === SIDEBAR_SETTINGS_USER_ONLY);
  assert.deepEqual(sent, []);
});

test("the user's own Workspace options change sends Orca's ui and settings patches to the engine", async () => {
  const { sent, fetcher } = recorder();
  await writeSidebarSettings({ ui: { groupBy: 'workspace-status', collapsedGroups: [] } }, fetcher);
  await writeSidebarSettings({ settings: { compactWorktreeCards: true }, ui: { worktreeCardProperties: ['status'] } }, fetcher);
  await writeSidebarSettings({}, fetcher); // nothing to change: nothing sent
  assert.deepEqual(sent, [
    'POST /api/orca/sidebar/settings {"ui":{"groupBy":"workspace-status","collapsedGroups":[]}}',
    'POST /api/orca/sidebar/settings {"ui":{"worktreeCardProperties":["status"]},"settings":{"compactWorktreeCards":true}}',
  ]);
});
