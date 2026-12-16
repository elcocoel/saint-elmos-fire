// Agent switching on the real page (test_agent_switch.py starts the engine on a fresh Codex fixture chat).
// The oracle is Orca 1.4.309's own code (packages/orca-chat, lifted verbatim, generated chat.js): its words for the
// pending line, and the wire a send must carry (structuredAgentSessionSendWire) against what the scratch Orca holds in
// its queue. No other agent ever starts: the switching message waits behind the fixture's slow turn and is deleted
// before it runs; the other agent's models are this script's stand-in, so Orca never lists them.
// The CLI update section: the host's real check is read once; the section is then drawn from a stand-in answer (the
// fixture's CLI is current), and Update reaches only this script's fake run: nothing is ever run, not even in the
// scratch Orca. An agent's press of Update, and its call through the relay, are refused with nothing sent.
import { createRequire } from 'node:module';
import { launchTestBrowser } from './test_browser.mjs';
import {
  cliUpdatePromptView, cliUpdateViewFor, pendingSwitchNotice, resolveModelCliUpdatePrompt, sessionCliUpdateFromView,
  structuredAgentLabel, structuredAgentSessionSendWire,
} from '../../../../packages/orca-chat/src/generated/chat.js';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node agent_switch_e2e.mjs <base> <chat>');
  process.exit(2);
}
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs, stepMs = 250) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > end) return value;
    await sleep(stepMs);
  }
}
const call = (method, path, body, headers = {}) => fetch(`${base}${path}`, {
  method, headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const post = (path, body) => call('POST', path, body).then((response) => response.json());
const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });
const liveState = () => fetch(`${base}/api/orca/live/state`).then((response) => response.json());
const text = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
const queued = async () => (await liveState()).chats?.[chat]?.queuedMessages ?? [];
const words = (card) => JSON.stringify(card?.body ?? card ?? '');

// The other agent's models: a stand-in, so Orca never lists (or starts) the other agent for this test.
const STAND_IN = [
  { id: 'stand-in-large', label: 'Stand-in Large', description: 'For this test only', isDefault: true,
    efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }], defaultEffort: 'high' },
  { id: 'stand-in-small', label: 'Stand-in Small', description: null, isDefault: false, efforts: [], defaultEffort: null },
];

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
let switching = null;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  const standIns = [];
  await page.route('**/api/workspaces/models?**', async (route) => {
    const agent = new URL(route.request().url()).searchParams.get('agent');
    if (agent === 'codex') return route.continue();
    standIns.push(agent);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agent, models: STAND_IN }) });
  });
  // No update ever runs from this page: every run is answered here, never by the engine (nor the scratch Orca).
  await page.route('**/api/chats/*/cli-update/run', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, output: 'blocked by the test' }) }));
  // The CLI check of another agent: a stand-in too, so Orca never reads (runs) that agent's CLI for this test.
  await page.route('**/api/chats/*/cli-update?**', async (route) => {
    const agent = new URL(route.request().url()).searchParams.get('agent');
    if (agent === 'codex') return route.continue();
    standIns.push(`cli:${agent}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ updates: [], current: [agent] }) });
  });
  await page.goto(base);
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  let opened = null;
  await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 30000, 1000);
  check('the chat opens', opened.ok !== false, JSON.stringify(opened).slice(0, 160));
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);

  // First a slow turn (the fixture streams for about 36 s): every pick below is made while the chat works, so a
  // message carrying it waits in Orca's queue and never starts the other agent.
  const slow = await post('/api/turn', { text: 'Write the numbers from one to three hundred.', sessionId: chat });
  check('the chat starts a slow turn', slow.ok !== false, JSON.stringify(slow).slice(0, 160));
  const working = async () => (await liveState()).chats?.[chat]?.working === true;
  check('the chat works', await waitFor(working, 20000, 200));

  // The rail: Orca's agents for this workspace, the running one selected.
  const trigger = page.locator('.fm-model-trigger').first();
  await trigger.waitFor({ timeout: 30000 });
  const before = text(await trigger.textContent());
  await trigger.click();
  const rail = page.locator('.fm-popover--model [role="tablist"][aria-label="Agents"]');
  const railShown = await rail.waitFor({ timeout: 30000 }).then(() => true, () => false);
  const tabs = railShown ? await rail.locator('[role="tab"]').evaluateAll((nodes) => nodes.map((node) => ({
    label: node.getAttribute('aria-label'), selected: node.getAttribute('aria-selected') === 'true',
  }))) : [];
  check('the model popover has the agent rail', railShown && tabs.length > 1, tabs.map((tab) => tab.label).join(','));
  check('the running agent is the selected tab', tabs.find((tab) => tab.selected)?.label === structuredAgentLabel('codex'),
    JSON.stringify(tabs.find((tab) => tab.selected)));
  const other = tabs.find((tab) => !tab.selected && tab.label === structuredAgentLabel('claude')) ?? tabs.find((tab) => !tab.selected);
  const otherAgent = (await (await fetch(`${base}/api/chats/${chat}/agent-pick?agents=true`)).json()).agents
    ?.find((agent) => structuredAgentLabel(agent) === other?.label);
  check('another agent is offered', !!otherAgent, other?.label);

  // An agent's token never picks for the user.
  const byAgent = await call('POST', `/api/chats/${chat}/agent-pick`, { agent: otherAgent }, { Authorization: 'Bearer agent' });
  check("an agent's call can't pick", byAgent.status === 403, String(byAgent.status));

  // Another agent's model, picked for the next message.
  await rail.locator(`[role="tab"][aria-label="${other.label}"]`).click();
  const small = page.locator('.fm-popover--model .fm-model-item', { hasText: 'Stand-in Small' });
  await small.waitFor({ timeout: 10000 });
  check("the other agent's models show", standIns.includes(otherAgent), standIns.join(','));
  const picked = page.waitForResponse((response) => response.url().endsWith(`/api/chats/${chat}/agent-pick`)
    && response.request().method() === 'POST');
  await small.click();
  const pickAnswer = await (await picked).json();
  check('the pick is saved for the next message', pickAnswer.pick?.agent === otherAgent
    && pickAnswer.pick?.options?.model === 'stand-in-small' && pickAnswer.pick?.pickedFromAgent === 'codex', JSON.stringify(pickAnswer));
  const notice = page.locator('.fm-popover--model .fm-switch-notice[role="status"]');
  const noticeText = text(await notice.textContent().catch(() => ''));
  check("the pending line is Orca's", noticeText.startsWith(pendingSwitchNotice(otherAgent)) && /Cancel$/.test(noticeText), noticeText);
  await page.keyboard.press('Escape');
  await waitFor(async () => (await page.locator('.fm-popover--model').count()) === 0, 3000);
  const after = text(await trigger.textContent());
  check("the trigger names the picked model while it waits", after.startsWith('Stand-in Small') && after !== before, `${before} -> ${after}`);
  check('the trigger says where the next message goes', (await trigger.getAttribute('aria-description')) === pendingSwitchNotice(otherAgent));

  // A message while the chat works: Orca takes it into its queue with the pick (no other agent starts while it waits).
  if (!(await working())) throw new Error('the slow turn ended before the switching message; nothing sent');
  const textarea = page.locator('textarea.se-composer-textarea').first();
  await textarea.fill('A message for the picked agent.');
  await textarea.press('Enter');
  const card = await waitFor(async () => (await queued()).find((entry) => words(entry).includes('A message for the picked agent.')), 15000, 200);
  switching = card ?? null;
  const want = structuredAgentSessionSendWire({ requested: 'queue-if-active', queueSupported: true,
    targetSelection: { agent: otherAgent, options: { model: 'stand-in-small' } }, currentAgent: 'codex' });
  // Orca's queued card names the agent its pick moves the chat to (QueuedMessageCard.targetAgent).
  check("Orca holds the message in its queue for the picked agent, as Orca's wire sends it",
    !!card && want.delivery === 'queue-if-active' && card.targetAgent === want.targetSelection.agent,
    JSON.stringify({ targetAgent: card?.targetAgent, want }));
  const del = card ? await call('DELETE', `/api/chats/${chat}/queue/${encodeURIComponent(card.messageId ?? card.id)}`) : null;
  const gone = await waitFor(async () => !(await queued()).some((entry) => words(entry).includes('A message for the picked agent.')), 10000, 200);
  check('the switching message is deleted from Orca before it runs', del?.status === 200 && gone, String(del?.status));
  if (gone) switching = null;

  // Cancel: the pick goes; the next message carries none.
  const held = await (await fetch(`${base}/api/chats/${chat}/agent-pick`)).json();
  check('the pick waits on after a message was queued with it', held.pick?.agent === otherAgent, JSON.stringify(held));
  await trigger.click();
  const cancel = page.locator('.fm-popover--model .fm-switch-notice[role="status"] button', { hasText: 'Cancel' });
  if (!(await cancel.waitFor({ timeout: 10000 }).then(() => true, () => false))) {
    console.log(`     popover: ${text(await page.locator('.fm-popover--model').textContent().catch(() => 'none'))}`);
  }
  await cancel.click({ timeout: 5000 });
  const cleared = await waitFor(async () => (await (await fetch(`${base}/api/chats/${chat}/agent-pick`)).json()).pick === null, 5000);
  check('Cancel clears the pick', !!cleared);
  await page.keyboard.press('Escape');
  check('the trigger is as before', await waitFor(async () => text(await trigger.textContent()) === before, 5000), text(await trigger.textContent()));
  if (!(await working())) throw new Error('the slow turn ended before the plain message; nothing sent');
  await textarea.fill('A message for the same agent.');
  await textarea.press('Enter');
  // Codex steers by injection, so Orca hands a plain message to the running turn
  // (structured-agent-session-queued-wiring.ts:83-97) rather than holding it; only a switching
  // send waits for the turn's end. Either way it stays with the running agent.
  const said = page.locator('body', { hasText: 'A message for the same agent.' });
  let plain = null;
  const landed = await waitFor(async () => {
    plain = (await queued()).find((entry) => words(entry).includes('A message for the same agent.')) ?? null;
    return plain !== null || (await said.count()) > 0;
  }, 15000, 50);
  const stayed = await (await fetch(`${base}/api/chats/${chat}/agent-pick?agents=true`)).json();
  check('an unswitched message stays with the running agent',
    !!landed && (plain === null || plain.targetAgent === undefined) && stayed.activeAgent === 'codex' && stayed.pick === null,
    JSON.stringify({ queued: plain ? { targetAgent: plain.targetAgent ?? null } : 'joined the turn', activeAgent: stayed.activeAgent, pick: stayed.pick }));
  if (plain) await call('DELETE', `/api/chats/${chat}/queue/${encodeURIComponent(plain.messageId ?? plain.id)}`);
  await post('/api/cancel', { conversationId: chat, turnId: '' }).catch(() => null);
  // The CLI update section (Orca's NativeChatModelCliUpdatePrompt). The host's own answer first (a read).
  const real = await (await fetch(`${base}/api/chats/${chat}/cli-update?agent=codex&refresh=true`)).json();
  check("the host answers the CLI check for the chat's agent", Array.isArray(real.updates), JSON.stringify(real).slice(0, 160));
  const answer = { updates: [{ agent: 'codex', installedVersion: '0.150.0', latestVersion: '0.180.0', command: 'codex update',
    runnable: true, models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', minVersion: '0.173.0' }] }], current: [] };
  const standAnswer = (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
  await page.route('**/api/chats/*/cli-update?**', standAnswer);
  const runs = [];
  const fakeRun = (route) => {
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: false, output: 'fake: nothing ran', command: 'codex update' }) });
  };
  await page.route('**/api/chats/*/cli-update/run', fakeRun);
  await trigger.click();
  const section = page.locator('.fm-popover--model [data-cli-update-prompt="codex"]');
  const shownSection = await section.waitFor({ timeout: 10000 }).then(() => true, () => false);
  const listed = (await page.locator('.fm-popover--model .fm-model-item').evaluateAll((items) => items.map((item) => item.title)));
  const session = sessionCliUpdateFromView(cliUpdateViewFor(answer, 'codex'));
  const wantCli = cliUpdatePromptView(resolveModelCliUpdatePrompt(session, new Set(listed), ''), session);
  const heading = text(await section.locator('.fm-cli-update-heading').textContent().catch(() => ''));
  const rows = await section.locator('[data-cli-update-model]').allTextContents().catch(() => []);
  check("the section names the models the CLI is too old for, in Orca's words", shownSection && heading === wantCli.heading
    && JSON.stringify(rows.map(text)) === JSON.stringify(wantCli.models.map((model) => model.name)), `${heading} | ${rows.join(',')}`);
  const update = section.locator('.fm-cli-update-action');
  check("its button is Orca's Update", text(await update.textContent()) === wantCli.actionLabel, text(await update.textContent()));
  // An agent's press, and an agent's call through the relay, are refused; nothing reaches the run.
  const found = await act('controls.find', { selector: '[data-cli-update-prompt] .fm-cli-update-action' });
  const handle = found.result?.controls?.[0]?.handle;
  const agentPress = handle ? await act('controls.activate', { handle }) : { ok: false, code: 'not_found' };
  check("an agent's press of Update is refused", agentPress.ok === false && agentPress.code === 'control_human_only', agentPress.code);
  const relayed = await act('agentCliUpdate.run', { chat, agent: 'codex' });
  check("the relay refuses an agent's update", relayed.ok === false && relayed.code === 'user_only', relayed.code);
  check('nothing was sent to run', runs.length === 0, String(runs.length));
  // The user's press reaches the (fake) run once; its failure shows Retry and the failure's details.
  await update.click();
  const retried = await waitFor(async () => text(await update.textContent()) === 'Retry', 10000, 100);
  check("the user's Update reaches the run once, and its failure says Retry", runs.length === 1 && runs[0]?.agent === 'codex' && retried,
    JSON.stringify(runs));
  await section.locator('.fm-cli-update-failed').click();
  const failure = text(await section.locator('.fm-cli-update-failure').textContent().catch(() => ''));
  check("the failure's details are Orca's", failure.includes("Couldn't update Codex CLI") && failure.includes('fake: nothing ran')
    && failure.includes('Orca ran codex update on this computer'), failure.slice(0, 200));
  await page.locator('.fm-popover--model input[type="search"]').fill('totally-unknown-model');
  const hidden = await waitFor(async () => (await section.count()) === 0, 3000, 100);
  check('the search leaves the section out when no gated model matches', hidden);
  await page.keyboard.press('Escape');
  await page.unroute('**/api/chats/*/cli-update?**', standAnswer);
  await page.unroute('**/api/chats/*/cli-update/run', fakeRun);

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  // Never leave a pick or a message that would start another agent.
  await call('POST', `/api/chats/${chat}/agent-pick`, { agent: 'codex' }).catch(() => null);
  if (switching) {
    await call('DELETE', `/api/chats/${chat}/queue/${encodeURIComponent(switching.messageId ?? switching.id)}`).catch(() => null);
  }
  await browser.close();
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
