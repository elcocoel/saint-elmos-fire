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
import { Copy, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { readBotHomeFile, type BotSettingsPlace } from '@elmo/orca-client/bot-settings';
import {
  accessWrites, choices, computerPage, homeFileWrite, label, lines, memoryView, memoryWrites, permissionPage,
  shareWrites, toolWrites, update, writes,
  type BotSettingsPage, type BotSettingsRead, type BotWrite,
} from '@elmo/orca-bots/generated/bot-settings';
import { agentLabel, ChoiceList, SettingSwitch, SettingsGroup, SettingsRowView, useSend, type Settings } from './BotSettingsView';

type PageProps = { tree: TreeBot; read: BotSettingsRead; settings: Settings; place: BotSettingsPlace };

function Note({ children }: { children: React.ReactNode }) {
  return <p className="fm-bot-note">{children}</p>;
}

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
  return (
    <>
      <Note>{label('settings.bots.agentModelDescription')}</Note>
      <SettingsGroup id="agent" title={label('settings.bots.agent')}>
        <ChoiceList label={label('settings.bots.agent')} chosen={bot.agent}
          items={[...offered, ...Object.keys(unavailable)].filter((agent, at, all) => all.indexOf(agent) === at && choices.agents.includes(agent))
            .map((agent) => ({ id: agent, title: agentLabel(agent), detail: unavailable[agent] ? 'Not installed' : undefined }))}
          onChoose={(agent) => { if (!unavailable[agent]) send(writes.agent(bot, agent)); }} />
      </SettingsGroup>
      {models === null ? <Note>Loading…</Note> : models.length ? (
        <>
          <SettingsGroup id="model" title="Model">
            <ChoiceList label="Model" chosen={model?.id} items={models.map((entry) => ({ id: entry.id, title: entry.label || entry.id, detail: entry.id }))}
              onChoose={(id) => send(launch({ model: id }))} />
          </SettingsGroup>
          {model && model.efforts.length > 1 ? (
            <SettingsGroup id="effort" title="Effort">
              <ChoiceList label="Effort" chosen={effort} items={model.efforts.map((entry) => ({ id: entry.value, title: entry.label }))}
                onChoose={(value) => send(launch({ effort: value }))} />
            </SettingsGroup>
          ) : null}
          {bot.launch ? <button type="button" className="fm-bot-button fm-bot-button--ghost" data-launch-reset=""
            onClick={() => send(writes.launch(bot, null))}>{label('settings.bots.permissionReset')}</button> : null}
        </>
      ) : null}
    </>
  );
}

// ── Permissions (row 8) ─────────────────────────────────────────────────────

function PermissionsPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const page = permissionPage(read);
  const defaultMark = label('settings.bots.permissionDefaultShort');
  return (
    <>
      <ChoiceList label={label('settings.bots.permissions')} humanOnly disabled={page.asksNoApprovals}
        chosen={page.choices.find((choice) => choice.on)?.key ?? null}
        items={page.choices.map((choice) => ({ id: choice.key, title: choice.title, detail: choice.detail, mark: choice.isDefault ? defaultMark : undefined }))}
        onChoose={(key) => send(page.choices.find((choice) => choice.key === key)?.write)} />
      {page.pinnedLine ? (
        <div className="fm-bot-settings-inline">
          <Note>{page.pinnedLine}</Note>
          <button type="button" className="fm-bot-link" data-permission-reset="" data-surface-human-only="" onClick={() => send(page.reset)}>{label('settings.bots.permissionReset')}</button>
        </div>
      ) : null}
      <Note>{page.description}</Note>
    </>
  );
}

// ── Computer (row 9) ────────────────────────────────────────────────────────

function ComputerPage({ read }: PageProps) {
  const page = computerPage(read.bot, read.homePath ?? null);
  const [copied, setCopied] = useState(false);
  const path = read.homePath ?? page.rows[1]!.value;
  return (
    <>
      <SettingsGroup id="computer">
        {page.rows.map((row) => <SettingsRowView key={row.title} title={row.title} value={row.value} />)}
      </SettingsGroup>
      <button type="button" className="fm-bot-button" data-copy-path="" onClick={() => {
        void navigator.clipboard?.writeText(path).then(() => setCopied(true), () => undefined);
      }}><Copy aria-hidden="true" />{copied ? label('bots.settingsView.pathCopied') : label('bots.settingsView.copyPath')}</button>
      <Note>{page.foot}</Note>
    </>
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
  const title = label('settings.bots.lookAround.title');
  return (
    <>
      <SettingsGroup id="look-around">
        <SettingsRowView id="look-around-on" title={title} detail={label('settings.bots.lookAround.onDescription')}
          end={<SettingSwitch on={look.on} title={title} write={writes.lookAround(bot, { on: !look.on })} settings={settings} />} />
      </SettingsGroup>
      {look.on ? (
        <>
          <SettingsGroup id="look-around-every" title={label('settings.bots.lookAround.every')}>
            <ChoiceList label={label('settings.bots.lookAround.every')} chosen={look.every} items={choices.lookAroundEvery}
              onChoose={(every) => send(writes.lookAround(bot, { every }))} />
          </SettingsGroup>
          <Note>{label('settings.bots.lookAround.everyDescription', { agent: agentLabel(bot.agent) })}</Note>
          <SettingsGroup id="look-around-weekdays">
            <SettingsRowView title={label('settings.bots.lookAround.weekdaysOnly')}
              end={<SettingSwitch on={look.weekdaysOnly} title={label('settings.bots.lookAround.weekdaysOnly')}
                write={writes.lookAround(bot, { weekdaysOnly: !look.weekdaysOnly })} settings={settings} />} />
          </SettingsGroup>
          <SettingsGroup id="look-around-focus" title={label('settings.bots.lookAround.focus')}>
            <textarea ref={focusField} className="fm-bot-settings-text" aria-label={label('settings.bots.lookAround.focus')} data-look-focus=""
              maxLength={choices.lookAroundFocusMax} rows={3} value={focus}
              placeholder={label('settings.bots.lookAround.focusPlaceholder')} onChange={(event) => setFocus(event.target.value)}
              onBlur={() => { if (focus.trim() !== look.focus) send(writes.lookAround(bot, { focus: focus.trim() })); }} />
          </SettingsGroup>
          <Note>{label('settings.bots.lookAround.focusDescription')}</Note>
          <SettingsGroup id="look-around-last">
            <SettingsRowView title={label('settings.bots.lookAround.lastLooked')} detail={lines.lookAround(bot)}
              end={<button type="button" className="fm-bot-button" data-look-now="" disabled={settings.busy}
                onClick={() => send(writes.lookNow())}>{label('bots.upNext.lookNow')}</button>} />
          </SettingsGroup>
          <Note>{label('settings.bots.lookAround.whileRunning')}</Note>
        </>
      ) : null}
    </>
  );
}

// ── Memory upkeep (rows 17–20) ──────────────────────────────────────────────

function TidyUpPage({ read, settings }: PageProps) {
  const { bot } = read;
  const send = useSend(settings);
  const tidy = { on: true, every: 'night', at: '03:00', ...(read.tidyUp?.setting as object | undefined), ...bot.tidyUp };
  const last = read.tidyUp?.last ?? null;
  const title = label('settings.bots.tidyUp.title');
  return (
    <>
      <SettingsGroup id="tidy-up">
        <SettingsRowView id="tidy-up-on" title={title} detail={label('settings.bots.tidyUp.onDescription')}
          end={<SettingSwitch on={tidy.on} title={title} write={writes.tidyUp(bot, { on: !tidy.on })} settings={settings} />} />
      </SettingsGroup>
      {tidy.on ? (
        <>
          <SettingsGroup id="tidy-up-every" title={label('settings.bots.tidyUp.repeat')}>
            <ChoiceList label={label('settings.bots.tidyUp.repeat')} chosen={tidy.every} items={choices.tidyEvery}
              onChoose={(every) => send(writes.tidyUp(bot, { every }))} />
          </SettingsGroup>
          <SettingsGroup id="tidy-up-at" title={label('settings.bots.tidyUp.runAfter')}>
            <ChoiceList label={label('settings.bots.tidyUp.runAfter')} chosen={tidy.at} items={choices.tidyAt(tidy.at)}
              onChoose={(at) => send(writes.tidyUp(bot, { at }))} />
          </SettingsGroup>
          <Note>{label('settings.bots.tidyUp.usesComputerClock')}</Note>
        </>
      ) : null}
      <SettingsGroup id="tidy-up-last">
        <SettingsRowView title={label('settings.bots.tidyUp.lastTidied')}
          detail={last?.at ? lines.tidyUp(bot, last.at) : label('settings.bots.tidyUp.neverAnyTime')}
          end={<button type="button" className="fm-bot-button" data-tidy-now="" disabled={settings.busy || !!read.tidyUp?.running}
            onClick={() => send(writes.tidyNow())}>{read.tidyUp?.running ? label('settings.bots.tidyUp.tidying') : label('settings.bots.tidyUp.now')}</button>} />
        {last?.id ? (
          <SettingsRowView title={label('settings.bots.tidyUp.review')}
            detail={typeof last.changes === 'number' ? label('settings.bots.tidyUp.changes', { count: last.changes }) : undefined}
            end={<button type="button" className="fm-bot-button fm-bot-button--ghost" data-tidy-undo=""
              onClick={() => send(writes.tidyUndo(last.id!))}>{label('settings.bots.memoryHistory.undoAction')}</button>} />
        ) : null}
      </SettingsGroup>
    </>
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
  if (soul === undefined) return <Note>{label('bots.settingsView.reading', { file: 'SOUL.md' })}</Note>;
  if (draft !== null) {
    return (
      <>
        <textarea className="fm-bot-settings-text fm-bot-settings-text--long" aria-label={label('settings.bots.soul')} data-soul-edit=""
          value={draft} rows={16} onChange={(event) => setDraft(event.target.value)} />
        <div className="fm-bot-settings-actions">
          <button type="button" className="fm-bot-button fm-bot-button--ghost" onClick={() => setDraft(null)}>{label('settings.bots.cancel')}</button>
          <button type="button" className="fm-bot-button" data-soul-save="" onClick={() => {
            void settings.send(homeFileWrite(read, 'SOUL.md', draft)).then(() => setDraft(null), () => undefined);
          }}>{label('settings.bots.save')}</button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="fm-bot-settings-card fm-bot-settings-prose" data-soul="">{soul ?? ''}</div>
      <button type="button" className="fm-bot-button" data-soul-edit-start="" onClick={() => setDraft(soul ?? '')}>
        <PencilSimple aria-hidden="true" />{label('settings.bots.edit')}</button>
    </>
  );
}

function MemoryPage({ read, settings, place }: PageProps) {
  const send = useSend(settings);
  const file = useHomeFile(read.bot.id, 'MEMORY.md', read);
  const [tab, setTab] = useState<'facts' | 'history'>(place.memoryTab ?? 'facts');
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState<{ fact: string; text: string } | null>(null);
  const view = memoryView(file ?? null);
  const history = read.memoryHistory?.rows ?? [];
  return (
    <>
      <div className="fm-bot-settings-tabs" role="tablist" aria-label={label('settings.bots.memory')}>
        <button type="button" role="tab" aria-selected={tab === 'facts'} onClick={() => setTab('facts')}>{label('settings.bots.memoryFact')}</button>
        <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>History</button>
      </div>
      {tab === 'facts' ? (
        <>
          <form className="fm-bot-settings-inline" onSubmit={(event) => {
            event.preventDefault();
            if (adding.trim()) void settings.send(memoryWrites.add(adding.trim())).then(() => setAdding(''), () => undefined);
          }}>
            <input className="fm-bot-settings-field" aria-label={label('settings.bots.addMemory')} data-memory-add=""
              placeholder={label('settings.bots.addMemoryPlaceholder')} value={adding} onChange={(event) => setAdding(event.target.value)} />
            <button type="submit" className="fm-bot-button" aria-label={label('settings.bots.addMemory')}><Plus aria-hidden="true" /></button>
          </form>
          {file === undefined ? <Note>{label('bots.settingsView.reading', { file: 'MEMORY.md' })}</Note>
            : view.empty ? <Note>{label('settings.bots.memoryEmpty')}</Note> : (
              <SettingsGroup id="memory-facts">
                {view.facts.map((fact) => editing?.fact === fact.text ? (
                  <form key={fact.line} className="fm-bot-settings-row" onSubmit={(event) => {
                    event.preventDefault();
                    void settings.send(memoryWrites.edit(fact.text, editing?.text ?? fact.text)).then(() => setEditing(null), () => undefined);
                  }}>
                    <input className="fm-bot-settings-field" aria-label={label('settings.bots.editMemory')} value={editing?.text ?? ''} autoFocus
                      data-memory-edit={fact.text} onChange={(event) => setEditing({ fact: fact.text, text: event.target.value })} />
                    <button type="submit" className="fm-bot-button">{label('settings.bots.save')}</button>
                  </form>
                ) : (
                  <SettingsRowView key={fact.line} id={`fact-${fact.line}`} title={fact.text}
                    detail={fact.source ? label('settings.bots.memorySource', { source: fact.source }) : fact.date ?? undefined}
                    end={<span className="fm-bot-settings-row-tools">
                      <button type="button" className="fm-ws-action" aria-label={`${label('settings.bots.editMemory')} ${fact.text}`}
                        onClick={() => setEditing({ fact: fact.text, text: fact.text })}><PencilSimple aria-hidden="true" /></button>
                      <button type="button" className="fm-ws-action" aria-label={`${label('settings.bots.forget')} ${fact.text}`} data-memory-forget={fact.text}
                        onClick={() => send(memoryWrites.forget(fact.text))}><Trash aria-hidden="true" /></button>
                    </span>} />
                ))}
              </SettingsGroup>
            )}
          <Note>{view.lines}</Note>
        </>
      ) : history.length ? (
        <SettingsGroup id="memory-history">
          {history.map((row) => (
            <SettingsRowView key={row.id} id={`change-${row.id}`} title={String((row as { summary?: unknown }).summary ?? row.id)}
              detail={row.at ? new Date(row.at).toLocaleString() : undefined}
              end={<button type="button" className="fm-bot-button fm-bot-button--ghost" data-memory-undo={row.id}
                onClick={() => send(memoryWrites.undo(row.id))}>{label('settings.bots.memoryHistory.undoAction')}</button>} />
          ))}
        </SettingsGroup>
      ) : <Note>{label('settings.bots.memoryHistory.empty')}</Note>}
    </>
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
      {added.length ? (
        <SettingsGroup id="connectors" title={label('settings.bots.connectors')}>
          {added.map((connector) => (
            <SettingsRowView key={connector.id} id={`connector-${connector.id}`} title={connector.title}
              end={Object.keys(connector.clear).length ? <button type="button" className="fm-ws-action" aria-label={`Remove ${connector.title}`}
                data-connector-remove={connector.id} onClick={() => send(update(bot.id, connector.clear))}><Trash aria-hidden="true" /></button> : undefined} />
          ))}
        </SettingsGroup>
      ) : <Note>{label('bots.connectors.emptyNote', { name: bot.name })}</Note>}
      {present(bot.slack) || present(bot.slackApps) ? (
        <SettingsGroup id="slack-mirror">
          <SettingsRowView title="Mirror Slack threads" end={<SettingSwitch on={bot.slackMirror !== false} title="Mirror Slack threads"
            write={update(bot.id, { slackMirror: bot.slackMirror === false })} settings={settings} />} />
        </SettingsGroup>
      ) : null}
      {present(bot.telegramBots) ? (
        <SettingsGroup id="telegram-mirror">
          {/* Orca 1.4.315 has no Telegram mirroring and refuses the change: the switch shows the bot's value and can't be pressed. */}
          <SettingsRowView title="Mirror Telegram chats" end={<button type="button" role="switch" className="fm-view-switch"
            aria-label="Mirror Telegram chats" aria-checked={bot.telegramMirror === true} disabled
            style={{ opacity: 'var(--opacity-disabled)', cursor: 'default' }}
            data-setting-switch="Mirror Telegram chats"><span aria-hidden /></button>} />
        </SettingsGroup>
      ) : null}
      <Note>{label('settings.bots.addConnector')}: each service's sign-in opens in the browser.</Note>
    </>
  );
}

// ── Who can ask (row 25) ────────────────────────────────────────────────────

function WhoCanAskPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const { bot } = read;
  const members = bot.members ?? [];
  return (
    <>
      <SettingsGroup id="who-can-ask" title={label('bots.settingsView.whoCanAsk')}>
        <SettingsRowView title="You" value={label('bots.settingsPage.onlyYou')} />
        {members.map((member) => (
          <SettingsRowView key={`${member.source}:${member.workspaceId ?? ''}:${member.id}`} id={`member-${member.id}`}
            title={member.name || member.id} detail={member.source ?? 'slack'}
            end={<button type="button" className="fm-ws-action" aria-label={`Remove ${member.name || member.id}`} data-member-remove={member.id}
              onClick={() => send(accessWrites.removeMember(bot, member))}><Trash aria-hidden="true" /></button>} />
        ))}
      </SettingsGroup>
      {members.length ? <button type="button" className="fm-bot-button fm-bot-button--ghost" data-keep-only-me=""
        onClick={() => send(accessWrites.keepOnlyMe(bot))}>Keep only me</button> : null}
      {read.access.length ? (
        <SettingsGroup id="access-requests" title={label('settings.bots.connectorRequests', { count: read.access.length })}>
          {read.access.map((request) => (
            <SettingsRowView key={request.id} id={`request-${request.id}`} title={String(request.name ?? request.id)} detail={request.source}
              end={<span className="fm-bot-settings-row-tools">
                <button type="button" className="fm-bot-button fm-bot-button--ghost" data-access-decline={request.id}
                  onClick={() => send(accessWrites.decide(request.id, 'declined'))}>Decline</button>
                <button type="button" className="fm-bot-button" data-access-allow={request.id}
                  onClick={() => send(accessWrites.decide(request.id, 'granted'))}>Allow</button>
              </span>} />
          ))}
        </SettingsGroup>
      ) : null}
    </>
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
  const hostTitle = label('settings.bots.tools.hostMcp');
  return (
    <>
      <SettingsGroup id="tools-own" title={label('settings.bots.tools.title')}>
        {own.length ? own.map((tool) => (
          <SettingsRowView key={tool.name} id={`tool-${tool.name}`} title={tool.name}
            end={<button type="button" className="fm-ws-action" aria-label={`${label('settings.bots.tools.remove')} ${tool.name}`}
              data-tool-remove={tool.name} onClick={() => send(toolWrites.remove(bot, tool.name))}><Trash aria-hidden="true" /></button>} />
        )) : <SettingsRowView title={label('bots.settingsPage.none')} />}
      </SettingsGroup>
      {adding ? (
        <form className="fm-bot-settings-card fm-bot-settings-form" onSubmit={(event) => {
          event.preventDefault();
          let write: BotWrite;
          // A URL server as Orca's tool editor saves one (BotToolEditor.tsx): http, no headers.
          try { write = toolWrites.add(bot, { name: adding.name.trim(), url: adding.url.trim(), transport: 'http', headers: [] }); } catch { return; }
          void settings.send(write).then(() => setAdding(null), () => undefined);
        }}>
          <input className="fm-bot-settings-field" aria-label="Name" placeholder="Name" data-tool-name="" value={adding.name}
            onChange={(event) => setAdding({ ...adding, name: event.target.value })} />
          <input className="fm-bot-settings-field" aria-label="URL" placeholder="https://" data-tool-url="" value={adding.url}
            onChange={(event) => setAdding({ ...adding, url: event.target.value })} />
          <div className="fm-bot-settings-actions">
            <button type="button" className="fm-bot-button fm-bot-button--ghost" onClick={() => setAdding(null)}>{label('settings.bots.cancel')}</button>
            <button type="submit" className="fm-bot-button" data-tool-save="">{label('settings.bots.save')}</button>
          </div>
        </form>
      ) : <button type="button" className="fm-bot-button" data-tool-add="" onClick={() => setAdding({ name: '', url: '' })}>
        <Plus aria-hidden="true" />{label('settings.bots.tools.add')}</button>}
      <SettingsGroup id="tools-host">
        <SettingsRowView id="host-mcp" title={hostTitle}
          end={<SettingSwitch on={hostMcp} title={hostTitle} write={toolWrites.hostMcpServers(bot, !hostMcp)} settings={settings} />} />
      </SettingsGroup>
      {inherited.length ? (
        <SettingsGroup id="tools-inherited" title={label('settings.bots.tools.fromYoursOpen', { count: inherited.length, agent: agentLabel(bot.agent) })}>
          {inherited.map((tool) => <SettingsRowView key={tool.name} title={tool.name} />)}
        </SettingsGroup>
      ) : null}
      {inherited.length ? <Note>{label('settings.bots.tools.readOnly', { agent: agentLabel(bot.agent) })}</Note> : null}
    </>
  );
}

// ── Skills (row 27) ─────────────────────────────────────────────────────────

function SkillsPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const { bot } = read;
  const linked = bot.skillProjects ?? [];
  const projects = read.projects ?? [];
  return (
    <>
      <SettingsGroup id="skills" title={label('settings.bots.skills.title')}>
        {projects.length ? projects.map((project) => {
          const on = linked.includes(project.id);
          return <SettingsRowView key={project.id} id={`skill-project-${project.id}`} title={project.name}
            end={<SettingSwitch on={on} title={project.name} settings={settings}
              write={writes.skillProjects(bot, on ? linked.filter((id) => id !== project.id) : [...linked, project.id])} />} />;
        }) : <SettingsRowView title={label('settings.bots.skills.noMatch')} />}
        {linked.filter((id) => !projects.some((project) => project.id === id)).map((id) => (
          <SettingsRowView key={id} title={id} detail={label('settings.bots.skills.missing')}
            end={<button type="button" className="fm-bot-button fm-bot-button--ghost"
              onClick={() => send(writes.skillProjects(bot, linked.filter((other) => other !== id)))}>{label('settings.bots.skills.remove')}</button>} />
        ))}
      </SettingsGroup>
      <Note>{label('settings.bots.skills.link')}</Note>
    </>
  );
}

// ── Sharing (row 28) ────────────────────────────────────────────────────────

function SharingPage({ read, settings }: PageProps) {
  const send = useSend(settings);
  const links = (read.share?.links ?? []).filter((link) => !link.botId || link.botId === read.bot.id);
  return (
    <>
      <SettingsGroup id="sharing-links" title={label('bots.sharingPage.copyLink')}>
        {links.length ? links.map((link) => (
          <SettingsRowView key={link.shareId} id={`share-${link.shareId}`} title={label('bots.sharingPage.anyoneCanCopy')}
            end={<button type="button" className="fm-bot-button fm-bot-button--ghost" data-share-stop={link.shareId}
              onClick={() => send(shareWrites.stop(read.bot, link.shareId))}>{label('bots.sharingPage.stopSharing')}</button>} />
        )) : <SettingsRowView title={label('bots.settingsPage.none')} />}
      </SettingsGroup>
      <Note>{label('bots.teamShare.accessWarning', { host: label('bots.teamShare.thisComputer'), name: read.bot.name })}</Note>
    </>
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
