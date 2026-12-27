// The settings view's twelve pages (Orca 1.4.309 BotSettingsSubpage.tsx and the sections it mounts:
// settings/bots/BotGeneralSettings, BotLookAroundSection, BotTidyUpSection, BotSoulAndMemoryBodies, BotMemoryList,
// BotMemoryHistory, BotConnectorsSection, BotToolsSection, BotSkillsSection; settings-view/BotComputerPage,
// BotWhoCanAskPage, BotSharingPage; packages/orca-bots/lift/ref), drawn from Fire's model on Orca's own code.
//
// Rows drawn here (packages/orca-bots/rows.json): row 6 (Agent), row 7 (Model and options), row 8 (Permissions),
// row 9 (Computer), row 13 (Look around: how often), row 14 (Weekdays only), row 15 (Look for), row 16 (Look now),
// row 18 (Upkeep: how often), row 19 (Upkeep: at), row 20 (Tidy now, Undo, review), row 22 (Soul), row 23 (Memory),
// row 24 (Connectors), row 25 (Who can ask), row 26 (Tools), row 27 (Skills), row 28 (Sharing).
'use client';

import { useEffect, useRef, useState } from 'react';
import { Copy, PencilSimple, Trash } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { readBotHomeFile, type BotSettingsPlace } from '@elmo/orca-client/bot-settings';
import {
  accessWrites, choices, computerPage, homeFileWrite, label, lines, memoryView, memoryWrites, permissionPage,
  shareWrites, toolWrites, update, writes,
  type BotSettingsPage, type BotSettingsRead, type BotWrite,
} from '@elmo/orca-bots/generated/bot-settings';
import { SettingsGroups, type Rows, type SettingRow } from '@elmo/ui/settings/described';
import {
  SettingsButton, SettingsChoiceRows, SettingsCode, SettingsControls, SettingsField, SettingsForm, SettingsFormField, SettingsNote, SettingsRow,
  SettingsTextArea,
} from '@elmo/ui/settings/parts';
import { ModelPicker } from '@elmo/transcript/orca/components/native-chat/ModelPicker';
import { agentLabel, switchRow, useSend, type Settings } from './BotSettingsView';

type PageProps = { tree: TreeBot; read: BotSettingsRead; settings: Settings; place: BotSettingsPlace };

const options = (items: readonly { id: string | number; title: string }[]) => items.map((item) => ({ value: String(item.id), label: item.title }));
/** Takes one thing off a list: a tool, a person, a connector. */
const removal = (called: string, data: { [key: `data-${string}`]: string }, run: () => void) =>
  ({ verb: null, icon: <Trash aria-hidden="true" />, called, data, run });
const none = (name: string): SettingRow => ({ kind: 'status', id: 'none', name });

// ── Agent (row 6) and its model and options (row 7) ─────────────────────────

type ModelChoice = { id: string; label: string; isDefault: boolean; efforts: { value: string; label: string }[]; defaultEffort?: string | null };

function AgentPage({ read, settings }: PageProps) {
  const { bot } = read;
  const send = useSend(settings);
  const offered = read.agentChoices?.agents ?? [bot.agent];
  const unavailable = read.agentChoices?.unavailable ?? {};
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  useEffect(() => {
    if (!read.homeKey) return;
    let live = true;
    setModels(null);
    fetch(`/api/workspaces/models?worktree=${encodeURIComponent(read.homeKey)}&agent=${encodeURIComponent(bot.agent)}`)
      .then((response) => response.json()).then((body: { models?: ModelChoice[] }) => { if (live) setModels(body.models ?? []); }, () => { if (live) setModels([]); });
    return () => { live = false; };
  }, [read.homeKey, bot.agent]);
  const model = models?.find((entry) => entry.id === (bot.launch?.model ?? models.find((m) => m.isDefault)?.id));
  const effort = (bot.launch?.options?.effort as string | undefined) ?? model?.defaultEffort ?? null;
  const launch = (next: { model?: string; effort?: string }) => writes.launch(bot, {
    ...(next.model ?? bot.launch?.model ? { model: next.model ?? bot.launch?.model } : {}),
    ...(next.effort ?? bot.launch?.options?.effort ? { options: { ...bot.launch?.options, effort: next.effort ?? bot.launch?.options?.effort } } : {}),
  });
  const agents = [...offered, ...Object.keys(unavailable)].filter((agent, at, all) => all.indexOf(agent) === at && choices.agents.includes(agent));
  return (
    <SettingsGroups groups={[{ id: 'agent', rows: [
      { kind: 'picker', id: 'agent', name: label('settings.bots.agent'), help: label('settings.bots.agentModelDescription'), value: bot.agent, shown: agentLabel(bot.agent),
        options: agents.map((agent) => ({ value: agent, label: unavailable[agent] ? `${agentLabel(agent)} · Not installed` : agentLabel(agent), off: !!unavailable[agent] })),
        set: (agent) => { if (agent !== bot.agent) send(writes.agent(bot, agent)); } },
      models === null && { kind: 'status', id: 'model', name: 'Model', value: 'Loading…' },
      !!models?.length && { kind: 'control', id: 'model', name: 'Model', help: model && model.label && model.label !== model.id ? model.id : undefined,
        control: ({ helpId }) => <ModelPicker models={models} current={model?.id} shown="Default" describedBy={helpId}
          onChoose={(id) => { if (id !== model?.id) send(launch({ model: id })); }}
          effort={model && model.efforts.length > 1 ? { levels: model.efforts, value: effort,
            onChoose: (value) => { if (value !== effort) send(launch({ effort: value })); } } : null} /> },
      !!models?.length && !!bot.launch && { kind: 'action', id: 'launch-reset', name: label('settings.bots.permissionReset'), verb: 'Reset',
        data: { 'data-launch-reset': '' }, run: () => send(writes.launch(bot, null)) },
    ] }]} />
  );
}

// ── Permissions (row 8) ─────────────────────────────────────────────────────

function PermissionsPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const page = permissionPage(read);
  const defaultMark = label('settings.bots.permissionDefaultShort');
  return (
    <>
      <SettingsChoiceRows label={label('settings.bots.permissions')} humanOnly disabled={page.asksNoApprovals}
        value={page.choices.find((choice) => choice.on)?.key}
        options={page.choices.map((choice) => ({ value: choice.key, label: choice.title, description: choice.detail, mark: choice.isDefault ? defaultMark : undefined }))}
        onChange={(key) => send(page.choices.find((choice) => choice.key === key)?.write)} />
      <SettingsGroups groups={[{ rows: [!!page.pinnedLine && { kind: 'action', id: 'permission-reset', name: label('settings.bots.permissionReset'), help: page.pinnedLine,
        verb: 'Reset', userOnly: true, data: { 'data-permission-reset': '' }, run: () => send(page.reset) }] }]} />
      <SettingsNote>{page.description}</SettingsNote>
    </>
  );
}

// ── Computer (row 9) ────────────────────────────────────────────────────────

function ComputerPage({ read }: PageProps) {
  const page = computerPage(read.bot, read.homePath ?? null);
  const [copied, setCopied] = useState(false);
  const path = read.homePath ?? page.rows[1]!.value;
  return (
    <SettingsGroups groups={[{ id: 'computer', after: <SettingsNote>{page.foot}</SettingsNote>, rows: [
      ...page.rows.map((row): SettingRow => ({ kind: 'status', name: row.title, value: row.value })),
      { kind: 'action', id: 'copy-path', name: label('bots.settingsView.copyPath'), icon: <Copy aria-hidden="true" />,
        verb: copied ? label('bots.settingsView.pathCopied') : 'Copy', data: { 'data-copy-path': '' },
        run: () => void navigator.clipboard?.writeText(path).then(() => setCopied(true), () => undefined) },
    ] }]} />
  );
}

// ── Look around (rows 12–16) ────────────────────────────────────────────────

type Look = { on: boolean; every: string; weekdaysOnly: boolean; focus: string };

function LookAroundPage({ read, settings }: PageProps) {
  const { bot } = read;
  const send = useSend(settings);
  const look: Look = { on: true, every: 'every-4h', weekdaysOnly: true, focus: '', ...(bot.lookAround as Partial<Look> | undefined) };
  const [focus, setFocus] = useState(look.focus);
  const focusField = useRef<HTMLTextAreaElement>(null);
  // Orca's words on each read (a change and its undo can land in one read), unless the user is typing.
  useEffect(() => { if (document.activeElement !== focusField.current) setFocus(look.focus); }, [bot]); // eslint-disable-line react-hooks/exhaustive-deps -- each read
  return (
    <SettingsGroups groups={[
      { id: 'look-around', rows: [
        switchRow(settings, send, label('settings.bots.lookAround.title'), look.on, writes.lookAround(bot, { on: !look.on }),
          { id: 'look-around-on', help: label('settings.bots.lookAround.onDescription') }),
        look.on && { kind: 'picker', id: 'look-around-every', name: label('settings.bots.lookAround.every'),
          help: label('settings.bots.lookAround.everyDescription', { agent: agentLabel(bot.agent) }), value: look.every, options: options(choices.lookAroundEvery),
          set: (every) => { if (every !== look.every) send(writes.lookAround(bot, { every })); } },
        look.on && switchRow(settings, send, label('settings.bots.lookAround.weekdaysOnly'), look.weekdaysOnly,
          writes.lookAround(bot, { weekdaysOnly: !look.weekdaysOnly })),
        look.on && { kind: 'control', id: 'look-around-focus', name: label('settings.bots.lookAround.focus'),
          help: label('settings.bots.lookAround.focusDescription'), stack: true, control: ({ labelId, helpId }) =>
            <SettingsTextArea ref={focusField} aria-labelledby={labelId} aria-describedby={helpId} data-look-focus="" maxLength={choices.lookAroundFocusMax}
              rows={3} value={focus} placeholder={label('settings.bots.lookAround.focusPlaceholder')} onChange={(event) => setFocus(event.target.value)}
              onBlur={() => { if (focus.trim() !== look.focus) send(writes.lookAround(bot, { focus: focus.trim() })); }} /> },
      ] },
      look.on && { id: 'look-around-last', after: <SettingsNote>{label('settings.bots.lookAround.whileRunning')}</SettingsNote>, rows: [
        { kind: 'action', name: label('settings.bots.lookAround.lastLooked'), help: lines.lookAround(bot), verb: label('bots.upNext.lookNow'),
          off: settings.busy, data: { 'data-look-now': '' }, run: () => send(writes.lookNow()) },
      ] },
    ]} />
  );
}

// ── Memory upkeep (rows 17–20) ──────────────────────────────────────────────

function TidyUpPage({ read, settings }: PageProps) {
  const { bot } = read;
  const send = useSend(settings);
  const tidy = { on: true, every: 'night', at: '03:00', ...(read.tidyUp?.setting as object | undefined), ...bot.tidyUp };
  const last = read.tidyUp?.last ?? null;
  return (
    <SettingsGroups groups={[
      { id: 'tidy-up', rows: [
        switchRow(settings, send, label('settings.bots.tidyUp.title'), tidy.on, writes.tidyUp(bot, { on: !tidy.on }),
          { id: 'tidy-up-on', help: label('settings.bots.tidyUp.onDescription') }),
        tidy.on && { kind: 'picker', id: 'tidy-up-every', name: label('settings.bots.tidyUp.repeat'), value: tidy.every, options: options(choices.tidyEvery),
          set: (every) => { if (every !== tidy.every) send(writes.tidyUp(bot, { every })); } },
        tidy.on && { kind: 'picker', id: 'tidy-up-at', name: label('settings.bots.tidyUp.runAfter'), help: label('settings.bots.tidyUp.usesComputerClock'),
          value: tidy.at, options: options(choices.tidyAt(tidy.at)), set: (at) => { if (at !== tidy.at) send(writes.tidyUp(bot, { at })); } },
      ] },
      { id: 'tidy-up-last', rows: [
        { kind: 'action', name: label('settings.bots.tidyUp.lastTidied'), help: last?.at ? lines.tidyUp(bot, last.at) : label('settings.bots.tidyUp.neverAnyTime'),
          verb: read.tidyUp?.running ? label('settings.bots.tidyUp.tidying') : label('settings.bots.tidyUp.now'), off: settings.busy || !!read.tidyUp?.running,
          data: { 'data-tidy-now': '' }, run: () => send(writes.tidyNow()) },
        !!last?.id && { kind: 'action', name: label('settings.bots.tidyUp.review'),
          help: typeof last.changes === 'number' ? label('settings.bots.tidyUp.changes', { count: last.changes }) : undefined,
          verb: label('settings.bots.memoryHistory.undoAction'), data: { 'data-tidy-undo': '' }, run: () => send(writes.tidyUndo(last.id!)) },
      ] },
    ]} />
  );
}

// ── Soul (row 22) and Memory (row 23): the home folder's files ──────────────

function useHomeFile(botId: string, path: string, revision: unknown) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    readBotHomeFile(botId, path).then((content) => { if (live) setText(content); }, () => { if (live) setText(null); });
    return () => { live = false; };
  }, [botId, path, revision]);
  return text;
}

function SoulPage({ read, settings }: PageProps) {
  const soul = useHomeFile(read.bot.id, 'SOUL.md', read);
  const [draft, setDraft] = useState<string | null>(null);
  const name = label('settings.bots.soul');
  if (soul === undefined) return <SettingsNote live>{label('bots.settingsView.reading', { file: 'SOUL.md' })}</SettingsNote>;
  return (
    <SettingsGroups groups={[{ id: 'soul', rows: [
      { kind: 'action', name: 'SOUL.md', verb: label('settings.bots.edit'), called: `${label('settings.bots.edit')} ${name}`, icon: <PencilSimple aria-hidden="true" />,
        off: draft !== null, data: { 'data-soul-edit-start': '' }, run: () => setDraft(soul ?? '') },
      draft === null ? !!soul && { kind: 'own', id: 'soul-text', piece: <SettingsCode label={name} data-soul="">{soul}</SettingsCode> }
        : { kind: 'own', id: 'soul-edit', piece: <SettingsForm label={name} submit={label('settings.bots.save')} cancel={label('settings.bots.cancel')}
          busy={settings.busy} data-soul-save="" onCancel={() => setDraft(null)}
          onSubmit={() => void settings.send(homeFileWrite(read, 'SOUL.md', draft)).then(() => setDraft(null), () => undefined)}>
          <SettingsTextArea aria-label={name} data-soul-edit="" value={draft} rows={16} autoFocus onChange={(event) => setDraft(event.target.value)} />
        </SettingsForm> },
    ] }]} />
  );
}

function MemoryPage({ read, settings, place }: PageProps) {
  const send = useSend(settings);
  const file = useHomeFile(read.bot.id, 'MEMORY.md', read);
  const [tab, setTab] = useState<string>(place.memoryTab ?? 'facts');
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState<{ fact: string; text: string } | null>(null);
  const view = memoryView(file ?? null);
  const history = read.memoryHistory?.rows ?? [];
  const facts: Rows = view.facts.map((fact): SettingRow => editing?.fact === fact.text
    ? { kind: 'own', id: `fact-${fact.line}`, piece: <SettingsForm label={label('settings.bots.editMemory')} submit={label('settings.bots.save')}
      cancel={label('settings.bots.cancel')} busy={settings.busy} onCancel={() => setEditing(null)}
      onSubmit={() => void settings.send(memoryWrites.edit(fact.text, editing.text)).then(() => setEditing(null), () => undefined)}>
      <SettingsField width="wide" label={label('settings.bots.editMemory')} value={editing.text} autoFocus data-memory-edit={fact.text}
        onChange={(event) => setEditing({ fact: fact.text, text: event.target.value })} />
    </SettingsForm> }
    : { kind: 'actions', id: `fact-${fact.line}`, name: fact.text,
      help: fact.source ? label('settings.bots.memorySource', { source: fact.source }) : fact.date ?? undefined, actions: [
        { verb: null, icon: <PencilSimple aria-hidden="true" />, called: `${label('settings.bots.editMemory')} ${fact.text}`,
          run: () => setEditing({ fact: fact.text, text: fact.text }) },
        removal(`${label('settings.bots.forget')} ${fact.text}`, { 'data-memory-forget': fact.text }, () => send(memoryWrites.forget(fact.text))),
      ] });
  return (
    <SettingsGroups groups={[
      { id: 'memory', rows: [
        { kind: 'choice', id: 'memory-tab', name: 'Show', value: tab, set: setTab,
          options: [{ value: 'facts', label: label('settings.bots.memoryFact') }, { value: 'history', label: 'History' }] },
        tab === 'facts' && { kind: 'own', id: 'memory-add', piece: <SettingsRow label={label('settings.bots.addMemory')} stack onSubmit={(event) => {
          event.preventDefault();
          if (adding.trim()) void settings.send(memoryWrites.add(adding.trim())).then(() => setAdding(''), () => undefined);
        }}>{({ labelId }) => <SettingsControls>
          <SettingsField width="wide" labelledBy={labelId} data-memory-add="" placeholder={label('settings.bots.addMemoryPlaceholder')} value={adding}
            onChange={(event) => setAdding(event.target.value)} />
          <SettingsButton type="submit" label={label('settings.bots.addMemory')} disabled={!adding.trim()}>Add</SettingsButton>
        </SettingsControls>}</SettingsRow> },
      ] },
      tab === 'facts' ? { id: 'memory-facts', rows: facts,
        after: file === undefined ? undefined : <SettingsNote>{view.lines}</SettingsNote> }
        : { id: 'memory-history', rows: history.map((row) => ({ kind: 'action', id: `change-${row.id}`, name: String((row as { summary?: unknown }).summary ?? row.id),
          help: row.at ? new Date(row.at).toLocaleString() : undefined, verb: label('settings.bots.memoryHistory.undoAction'), data: { 'data-memory-undo': row.id },
          run: () => send(memoryWrites.undo(row.id)) })) },
      tab === 'facts' && !facts.length && { rows: [none(file === undefined ? label('bots.settingsView.reading', { file: 'MEMORY.md' }) : label('settings.bots.memoryEmpty'))] },
      tab === 'history' && !history.length && { rows: [none(label('settings.bots.memoryHistory.empty'))] },
    ]} />
  );
}

// ── Connectors (row 24) ─────────────────────────────────────────────────────

/** The record's connector fields, as Orca's owner page reads them (bots.connectors is a bot's own). */
const CONNECTOR_FIELDS: { id: string; title: string; fields: string[]; clear: Record<string, unknown> }[] = [
  { id: 'slack', title: 'Slack', fields: ['slack', 'slackApps'], clear: { slack: null, slackApps: [] } },
  { id: 'linear', title: 'Linear', fields: ['linear', 'linearWorkspaces'], clear: { linear: null, linearWorkspaces: [] } },
  { id: 'github', title: 'GitHub', fields: ['github'], clear: { github: null } },
  { id: 'google', title: 'Google', fields: ['google', 'googleAccounts'], clear: {} },
  { id: 'discord', title: 'Discord', fields: ['discordServers'], clear: { discordServers: [] } },
  { id: 'telegram', title: 'Telegram', fields: ['telegramBots'], clear: { telegramBots: [] } },
  { id: 'lark', title: 'Lark', fields: ['larkApps'], clear: { larkApps: [] } },
];
const present = (value: unknown) => Array.isArray(value) ? value.length > 0 : !!value;

function ConnectorsPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const { bot } = read;
  const added = CONNECTOR_FIELDS.filter((connector) => connector.fields.some((field) => present(bot[field])));
  return (
    <>
      <SettingsGroups groups={[
        { id: 'connectors', rows: added.length ? added.map((connector): SettingRow => Object.keys(connector.clear).length
          ? { kind: 'action', id: `connector-${connector.id}`, name: connector.title,
            ...removal(`Remove ${connector.title}`, { 'data-connector-remove': connector.id }, () => send(update(bot.id, connector.clear))) }
          : { kind: 'status', id: `connector-${connector.id}`, name: connector.title })
          : [none(label('bots.connectors.emptyNote', { name: bot.name }))] },
        { id: 'mirror', rows: [
          (present(bot.slack) || present(bot.slackApps)) && switchRow(settings, send, 'Mirror Slack threads', bot.slackMirror !== false,
            update(bot.id, { slackMirror: bot.slackMirror === false })),
          // Orca 1.4.315 has no Telegram mirroring and refuses the change: the switch shows the bot's value and can't be pressed.
          present(bot.telegramBots) && { kind: 'switch', name: 'Mirror Telegram chats', on: bot.telegramMirror === true, off: true, set: () => undefined },
        ] },
      ]} />
      <SettingsNote>{label('settings.bots.addConnector')}: each service's sign-in opens in the browser.</SettingsNote>
    </>
  );
}

// ── Who can ask (row 25) ────────────────────────────────────────────────────

function WhoCanAskPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const { bot } = read;
  const members = bot.members ?? [];
  return (
    <SettingsGroups groups={[
      { id: 'who-can-ask', rows: [
        { kind: 'status', name: 'You', value: label('bots.settingsPage.onlyYou') },
        ...members.map((member): SettingRow => ({ kind: 'action', id: `member-${member.id}`, name: member.name || member.id, help: member.source ?? 'slack',
          ...removal(`Remove ${member.name || member.id}`, { 'data-member-remove': member.id }, () => send(accessWrites.removeMember(bot, member))) })),
        !!members.length && { kind: 'action', id: 'keep-only-me', name: 'Keep only me', help: 'Removes everyone else.', verb: 'Remove all',
          data: { 'data-keep-only-me': '' }, run: () => send(accessWrites.keepOnlyMe(bot)) },
      ] },
      { id: 'access-requests', title: label('settings.bots.connectorRequests', { count: read.access.length }), userOnly: true,
        rows: read.access.map((request) => ({ kind: 'actions', id: `request-${request.id}`, name: String(request.name ?? request.id), help: request.source, actions: [
          { verb: 'Decline', data: { 'data-access-decline': request.id }, run: () => send(accessWrites.decide(request.id, 'declined')) },
          { verb: 'Allow', data: { 'data-access-allow': request.id }, run: () => send(accessWrites.decide(request.id, 'granted')) },
        ] })) },
    ]} />
  );
}

// ── Tools (row 26) ──────────────────────────────────────────────────────────

function ToolsPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const { bot } = read;
  const own = read.tools?.own ?? [];
  const inherited = read.tools?.inherited ?? [];
  const [adding, setAdding] = useState<{ name: string; url: string } | null>(null);
  const hostMcp = read.tools?.hostMcpServers === true;
  const add = label('settings.bots.tools.add');
  return (
    <SettingsGroups groups={[
      { id: 'tools-own', rows: [
        ...(own.length ? own.map((tool): SettingRow => ({ kind: 'action', id: `tool-${tool.name}`, name: tool.name,
          ...removal(`${label('settings.bots.tools.remove')} ${tool.name}`, { 'data-tool-remove': tool.name }, () => send(toolWrites.remove(bot, tool.name))) }))
          : [none(label('bots.settingsPage.none'))]),
        { kind: 'action', id: 'tool-add', name: add, verb: 'Add', off: !!adding, data: { 'data-tool-add': '' }, run: () => setAdding({ name: '', url: '' }) },
        !!adding && { kind: 'own', id: 'tool-form', piece: <SettingsForm label={add} submit={label('settings.bots.save')} cancel={label('settings.bots.cancel')}
          busy={settings.busy} data-tool-save="" onCancel={() => setAdding(null)} onSubmit={() => {
            let write: BotWrite;
            // A URL server as Orca's tool editor saves one (BotToolEditor.tsx): http, no headers.
            try { write = toolWrites.add(bot, { name: adding.name.trim(), url: adding.url.trim(), transport: 'http', headers: [] }); } catch { return; }
            void settings.send(write).then(() => setAdding(null), () => undefined);
          }}>
          <SettingsFormField label="Name"><SettingsField width="wide" data-tool-name="" autoFocus value={adding.name}
            onChange={(event) => setAdding({ ...adding, name: event.target.value })} /></SettingsFormField>
          <SettingsFormField label="URL"><SettingsField width="wide" placeholder="https://" data-tool-url="" value={adding.url}
            onChange={(event) => setAdding({ ...adding, url: event.target.value })} /></SettingsFormField>
        </SettingsForm> },
      ] },
      { id: 'tools-host', rows: [switchRow(settings, send, label('settings.bots.tools.hostMcp'), hostMcp, toolWrites.hostMcpServers(bot, !hostMcp), { id: 'host-mcp' })] },
      { id: 'tools-inherited', title: label('settings.bots.tools.fromYoursOpen', { count: inherited.length, agent: agentLabel(bot.agent) }),
        rows: inherited.map((tool) => ({ kind: 'status', name: tool.name })),
        after: <SettingsNote>{label('settings.bots.tools.readOnly', { agent: agentLabel(bot.agent) })}</SettingsNote> },
    ]} />
  );
}

// ── Skills (row 27) ─────────────────────────────────────────────────────────

function SkillsPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const { bot } = read;
  const linked = bot.skillProjects ?? [];
  const projects = read.projects ?? [];
  return (
    <SettingsGroups groups={[{ id: 'skills', after: <SettingsNote>{label('settings.bots.skills.link')}</SettingsNote>, rows: [
      ...(projects.length ? projects.map((project) => {
        const on = linked.includes(project.id);
        return switchRow(settings, send, project.name, on, writes.skillProjects(bot, on ? linked.filter((id) => id !== project.id) : [...linked, project.id]),
          { id: `skill-project-${project.id}` });
      }) : [none(label('settings.bots.skills.noMatch'))]),
      ...linked.filter((id) => !projects.some((project) => project.id === id)).map((id): SettingRow => ({ kind: 'action', id: `skill-missing-${id}`, name: id,
        help: label('settings.bots.skills.missing'), verb: label('settings.bots.skills.remove'),
        run: () => send(writes.skillProjects(bot, linked.filter((other) => other !== id))) })),
    ] }]} />
  );
}

// ── Sharing (row 28) ────────────────────────────────────────────────────────

function SharingPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const links = (read.share?.links ?? []).filter((link) => !link.botId || link.botId === read.bot.id);
  return (
    <SettingsGroups groups={[{ id: 'sharing-links', title: label('bots.sharingPage.copyLink'),
      after: <SettingsNote>{label('bots.teamShare.accessWarning', { host: label('bots.teamShare.thisComputer'), name: read.bot.name })}</SettingsNote>,
      rows: links.length ? links.map((link): SettingRow => ({ kind: 'action', id: `share-${link.shareId}`, name: label('bots.sharingPage.anyoneCanCopy'),
        verb: label('bots.sharingPage.stopSharing'), data: { 'data-share-stop': link.shareId }, run: () => send(shareWrites.stop(read.bot, link.shareId)) }))
        : [none(label('bots.settingsPage.none'))] }]} />
  );
}

export function BotSettingsSubpage({ page, ...props }: PageProps & { page: BotSettingsPage }) {
  switch (page) {
    case 'agent': return <AgentPage {...props} />;
    case 'permissions': return <PermissionsPage {...props} />;
    case 'computer': return <ComputerPage {...props} />;
    case 'look-around': return <LookAroundPage {...props} />;
    case 'tidy-up': return <TidyUpPage {...props} />;
    case 'soul': return <SoulPage {...props} />;
    case 'memory': return <MemoryPage {...props} />;
    case 'connectors': return <ConnectorsPage {...props} />;
    case 'who-can-ask': return <WhoCanAskPage {...props} />;
    case 'tools': return <ToolsPage {...props} />;
    case 'skills': return <SkillsPage {...props} />;
    case 'sharing': return <SharingPage {...props} />;
  }
}
