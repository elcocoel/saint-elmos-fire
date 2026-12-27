// Every place that chooses a model, in a made-up world, each by its address: #message, #newchat, #handoff, #newbot, #bot,
// #recipe, #automation, #app/<app>/<section>. The model picker's look is one (model_places_e2e.mjs).
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { answerFromTheWorld, descriptions, homes, shellWithEverything, treeBot } from './settings_standard_world';

const LEVELS = [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }];
const MODELS = [
  { id: 'atlas-5', label: 'Atlas 5', isDefault: true, defaultEffort: 'high', efforts: LEVELS, effortOptions: LEVELS, supportsFastMode: true },
  { id: 'atlas-5-long', label: 'Atlas 5 with the long context window and a name to match', isDefault: false, defaultEffort: 'medium', efforts: LEVELS, effortOptions: LEVELS },
  { id: 'birch-4', label: 'Birch 4', isDefault: false, defaultEffort: 'low', efforts: LEVELS, effortOptions: LEVELS },
  { id: 'cedar-mini', label: 'Cedar mini', isDefault: false, efforts: [] },
];
const AGENTS = ['claude', 'codex', 'gemini'];
const recipeAgents = AGENTS.map((id, index) => ({ id, label: ['Claude', 'Codex', 'Gemini'][index]!, defaultModel: 'atlas-5', savedModel: '', savedEffort: '',
  models: MODELS.map(model => ({ value: model.id, label: model.label, defaultEffort: model.defaultEffort, efforts: model.efforts })) }));
const options = { sessionId: 'chat-one', agent: 'claude', model: 'atlas-5', effort: 'high', fastMode: false, models: MODELS, permissionModes: ['default'], permissionMode: 'default' };

answerFromTheWorld();
shellWithEverything();
const world = window.fetch;
const changed: Record<string, unknown> = {};
let launch = { model: 'atlas-5', options: { effort: 'high' } };
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href), path = url.pathname;
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  const sent = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  if (/^\/api\/chats\/[^/]+\/options$/.test(path)) return json(sent ? Object.assign(options, { [sent.key]: sent.value }) : options);
  if (path.endsWith('/agent-pick')) return json({ pick: null, activeAgent: 'claude', supported: true, worktree: 'made-up', agents: AGENTS });
  if (path.endsWith('/cli-update')) return new Response('null', { status: 404 });
  if (path === '/api/workspaces/agents') return json({ agents: AGENTS });
  if (path === '/api/workspaces/models' || path === '/api/bots-new/models') return json({ models: MODELS, current: { model: 'atlas-5', effort: 'high' } });
  if (path === '/api/bots-new') return json({ botsEnabled: true, agentChoices: { agents: AGENTS, defaultAgent: 'codex' }, hostPlatform: 'darwin', projects: [], repos: [], permissionSettings: {} });
  if (sent?.action === 'automations.agentChoices') return json({ ok: true, result: { view: { agents: AGENTS.map((id, index) => ({ id, label: recipeAgents[index]!.label, preferred: !index })),
    models: AGENTS.flatMap(agent => MODELS.map(({ id, label }) => ({ agent, id, label }))),
    efforts: AGENTS.flatMap(agent => MODELS.flatMap(model => model.efforts.map(level => ({ agent, model: model.id, id: level.value, label: level.label })))) } } });
  if (path === '/api/commands' && sent?.arguments?.changes) Object.assign(changed, sent.arguments.changes);
  if (path === '/api/bots/bot-one/settings' && sent) {
    launch = Object.values<{ launch?: typeof launch }>({ params: sent.params, ...sent.params }).find(value => value?.launch)?.launch ?? launch;
    return json({ ok: true, result: null });
  }
  const answer = await world(input, init);
  if (path === '/api/bots/bot-one/settings') { const read = await answer.json(); return json({ ...read, bot: { ...read.bot, launch } }); }
  if (path !== '/api/world' || !url.searchParams.get('kind')?.endsWith('Scope')) return answer;
  const body = await answer.json();
  for (const { entity } of body.entities) for (const [id, reading] of Object.entries<Record<string, unknown>>(entity.values)) {
    if (/^(?:model|modelDefault|planModel|defaultModelRef)$/.test(id)) entity.values[id] = { state: 'set', stored: true, value: 'atlas-5', options: MODELS.map(model => ({ value: model.id, label: model.label })) };
    else if (/^(?:effortLevel|planEffortLevel|defaultThinkingLevel)$/.test(id)) entity.values[id] = { state: 'set', stored: true, value: 'high' };
    else if (id.endsWith('.selection')) entity.values[id] = { state: 'set', value: ['claude', 'atlas-5', 'high'], agentPicker: { defaultAgent: 'codex', agents: recipeAgents } };
    else if (id.endsWith('.launchPreferences.model')) entity.values[id] = { ...reading, state: 'set', value: 'atlas-5', choicesByValue: Object.fromEntries(['default', 'first', 'second', ...AGENTS].map(agent => [agent, MODELS.map(model => ({ value: model.id, label: model.label }))])) };
    if (id in changed) entity.values[id] = changed[id] === null ? { ...entity.values[id], state: 'unset', stored: false, value: undefined } : { ...entity.values[id], value: changed[id] };
  }
  return json(body);
};

const { bootFireWindow } = await import('@elmo/composer-voice/fire-window');
await import('@elmo/side-pane/list-with-details.css');
await import('@elmo/side-pane/section-page.css');
await import('@elmo/side-pane/bot-page/bot-page.css');
await import('@elmo/chat-lifecycle/lifecycle.css');
bootFireWindow();
const { OrcaLiveContext } = await import('@elmo/orca-client/orca-live');
const { ChatComposerPickers } = await import('@elmo/transcript/orca/components/native-chat/ChatSettingsPicker');
const { NewChatDialog } = await import('@elmo/chat-lifecycle/NewChatDialog');
const { AgentSessionContinuationDialog } = await import('@elmo/chat-lifecycle/orca/components/agent-session-continuation/AgentSessionContinuationDialog');
const { NewBotDialog } = await import('@elmo/side-pane/bot-page/NewBotDialog');
const { BotSettingsView } = await import('@elmo/side-pane/bot-page/settings/BotSettingsView');
const { ListCommandPageForm } = await import('@elmo/side-pane/ListCommandPageForm');
const { SettingsFormView } = await import('@elmo/side-pane/SettingsFormView');
const { openBotSettings, useBotSettingsPlace } = await import('@elmo/orca-client/bot-settings');
const automations = (await import('../../../../packages/saint-elmo-contract/world/homes/orca/automations.json')).default;

const nothing = () => {};
const settingsRoot: React.CSSProperties = { height: '100vh', display: 'flex', flexDirection: 'column' };

function App({ app, section, groups }: { app: string; section: string; groups?: string[] }) {
  const found = descriptions.find(item => item.home === app && item.section === section)!;
  const keep = groups ? { ...found, pages: undefined, defaultPage: undefined, groups: found.groups.filter(group => groups.includes(group.id)).map(group => ({ ...group, collapsed: undefined })) } : found;
  return <div className="fm-shell fm-settings-root" style={settingsRoot}><SettingsFormView embedded home={homes.find(home => home.id === app)!} description={keep as never} /></div>;
}
function Bot() {
  const place = useBotSettingsPlace(treeBot.id);
  return <div className="fm-shell" data-standalone-panel="" data-sheet="open"><div className="fm-sidebar" style={{ width: 'min(340px, 100%)', height: '100vh', display: 'flex', flexDirection: 'column' }}>
    {place && <BotSettingsView bot={treeBot} place={place} revision="agent" />}</div></div>;
}
const request = { source: { sourceKind: 'chat', sourceTitle: 'The release notes', sourceAgent: 'codex', transcriptText: 'Made up', messages: [] }, worktreeId: 'made-up' } as never;
const live = { enabled: true } as never;

function Place({ view, one, two }: { view: string; one?: string; two?: string }) {
  const [open, setOpen] = useState(true);
  if (view === 'message') return <OrcaLiveContext.Provider value={live}><div style={{ position: 'fixed', inset: 'auto 0 24px', padding: '0 16px' }}>
    <div className="se-text-composer-widget"><ChatComposerPickers sessionId="chat-one" agentLabel="Claude" /></div></div></OrcaLiveContext.Provider>;
  if (view === 'newchat') return <NewChatDialog target={{ worktreeId: 'made-up', name: 'Example', branch: 'main', path: '/work/example' }} onClose={nothing} onStarted={nothing} />;
  if (view === 'handoff') return <AgentSessionContinuationDialog open={open} request={request} agents={AGENTS} destination={{ name: 'Example', branch: 'main' }} onOpenChange={setOpen} onStart={async () => true} />;
  if (view === 'newbot') return <NewBotDialog onClose={nothing} onCreated={nothing} />;
  if (view === 'bot') return <Bot />;
  if (view === 'recipe') return <App app="orca" section="owned-settings" groups={[descriptions.find(item => item.home === 'orca' && item.section === 'owned-settings')!.groups
    .find(group => group.fields.some(field => field.id === 'sourceControlAi.actions.commitMessage.selection'))!.id]} />;
  if (view === 'custom') return <App app="orca" section="owned-settings" groups={[descriptions.find(item => item.home === 'orca' && item.section === 'owned-settings')!.groups
    .find(group => group.fields.some(field => field.id === 'sourceControlAi.actions.fixChecks.launchPreferences.model'))!.id]} />;
  if (view === 'automation') return <ListCommandPageForm home="orca" form={automations.actions.find(action => action.command === 'automations.add')!.form as never} label="New automation"
    unavailable="Not there." failure="It did not work." onClose={nothing} onSubmit={async () => {}} />;
  return <App app={one!} section={two!} groups={descriptions.find(item => item.home === one && item.section === two)!.groups
    .filter(group => group.fields.some(field => /^(?:model|modelDefault|planModel|defaultModelRef|defaultThinkingLevel|effortLevel)$/.test(field.id))).map(group => group.id)} />;
}
const [view, one, two] = location.hash.slice(1).split('/');
if (view === 'bot') openBotSettings(treeBot.id, 'agent');
createRoot(document.getElementById('root')!).render(<Place view={view!} one={one} two={two} />);
