// Every layer for any app: a chat's controls show only what its app offers (offers.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

const { agentOf, homeOfId, notOfferedReason, offers, setOffers } = await import('../src/offers.ts');

test("Orca's own ids offer everything; another app's ids offer what it switched on", () => {
  setOffers([
    { id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'start', 'closeReopen'] },
    { id: 'claude', state: 'connecting', switchedOn: ['see', 'start'] },
  ]);
  assert.equal(homeOfId('codex~thread-1'), 'codex');
  assert.equal(homeOfId('claude_8b92aa6c_30be'), null, "Orca's chat ids have no ~");
  assert.equal(offers('claude_8b92aa6c_30be', 'handoff'), true);
  assert.equal(offers('r1::/Users/me/project', 'start'), true, "Orca's workspace ids too");
  assert.equal(offers('codex~thread-1', 'start'), true);
  assert.equal(offers('codex~/Users/me/project', 'closeReopen'), true, "a workspace of the app");
  assert.equal(offers('codex~thread-1', 'handoff'), false, 'not switched on');
  assert.equal(offers('claude~x', 'start'), false, 'an app still connecting offers nothing yet');
  assert.equal(offers('gone~x', 'start'), false, 'an app that left offers nothing');
  assert.equal(offers(null, 'start'), true);
});

test('a new answer replaces the old one', () => {
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'start'] }]);
  assert.equal(offers('codex~t', 'start'), true);
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see'] }]);
  assert.equal(offers('codex~t', 'start'), false, 'the user took the line back');
  setOffers([]);
  assert.equal(offers('codex~t', 'see'), false, 'disconnected');
});

test("a core feature an app can't do carries its bridge's reason; Orca's own never has one", () => {
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive'],
    notOffered: { start: "Hermes's local API has no way to open a chat.", models: 'One model only.' } }]);
  assert.equal(notOfferedReason('hermes~/x/project', 'start'), "Hermes's local API has no way to open a chat.");
  assert.equal(notOfferedReason('hermes~t1', 'models'), 'One model only.');
  assert.equal(notOfferedReason('hermes~t1', 'drive'), null, 'offered: no reason');
  assert.equal(notOfferedReason('hermes~t1', 'handoff'), null, 'not offered and no reason given');
  assert.equal(notOfferedReason('claude_abc', 'start'), null, "Orca's own chats");
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive', 'start'], notOffered: {} }]);
  assert.equal(notOfferedReason('hermes~/x/project', 'start'), null, 'it learned to start a chat');
});

test("Orca's Cursor chats keep Cursor's name; the chats of the app Fire has under that id are Grok Build's", async () => {
  const { agentIconName } = await import('@elmo/ui/orca/components/agent/AgentIcon');
  const name = (id: string) => agentIconName(agentOf(id, 'cursor'));
  assert.equal(name('cursor~grok-1234'), 'Grok Build');
  assert.equal(name('cursor~/work/project'), 'Grok Build', 'its workspaces too');
  assert.equal(name('cursor_8b92aa6c_30be'), 'Cursor');
  assert.equal(name('r1::/work/project'), 'Cursor');
  assert.equal(agentIconName(agentOf('grok_8b92aa6c_30be', 'grok')), 'Grok', "Orca's Grok is its own agent");
});
