// A bot's settings view in its right panel, as Orca 1.4.309 shows it (components/bots/settings-view/BotSettingsRoot.tsx,
// BotSettingsSubpage.tsx; packages/orca-bots/lift/ref): the bot's card, then Agent, Project, Schedule, Items, Soul and
// memory, Access, Sharing and Notifications, then Delete bot…; each row opens one of Orca's twelve pages.
//
// Everything on it is Orca's: the groups, rows, values, choices and words come from Fire's model of the view, which runs
// Orca's own code (@elmo/orca-bots, packages/orca-bots/src/settings.ts); every change is Orca's own method, sent by the
// engine as the person over Orca's pairing, and the page reads Orca's record back. Fire keeps nothing of a bot.
// The looks are the settings standard's (@elmo/ui/settings): a page here is its rows as data. The bot's own piece is its
// card: the picture and what it is made of.
//
// Rows drawn here (packages/orca-bots/rows.json): row 1 (name), row 2 (picture), row 3 (picture color), row 4 (outfit),
// row 5 (Share in the header), row 6 and row 7 (Agent row), row 8 (Permissions row), row 9 (Computer row), row 10
// (Active), row 11 (Project), row 12 (Look around switch), row 17 (Memory upkeep switch), row 21 (Items: stale after),
// row 29 (Mute notifications), row 30 (the three notifications), row 31 (Delete bot…). The pages are in
// BotSettingsPages.tsx.
'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ShareNetwork, Trash } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { useBotsChanged } from '@elmo/orca-client/orca-live';
import { closeBotSettings, openBotSettings, useBotSettings, type BotSettingsPlace, type BotSettingsState } from '@elmo/orca-client/bot-settings';
import {
  choices, label, pageTitle, permissionValue, pictureWrites, settingsRoot, shareActionLabel, writes,
  type BotSettingsPage, type BotSettingsRead, type BotWrite, type SettingsRow,
} from '@elmo/orca-bots/generated/bot-settings';
import { SettingsGroups, type SettingRow } from '@elmo/ui/settings/described';
import {
  SettingsBadge, SettingsButton, SettingsForm, SettingsNote, SettingsPanel, SettingsSections, SettingsSwitchRow, SettingsText, SettingsTextButton,
} from '@elmo/ui/settings/parts';
import { BotAvatar } from '../BotAvatar';
import { BotSettingsSubpage } from './BotSettingsPages';

export type Settings = BotSettingsState<BotSettingsRead>;

/** Orca's botAgentLabel (components/bots/bot-presentation.ts): Claude is "Claude Code"; every other agent by its name. */
export function agentLabel(agent: string): string {
  return agent === 'claude' ? label('bots.new.agentClaude') : tuiAgentDisplayName(agent) ?? agent;
}

/** Sends one change; Orca's refusal shows on the page (Settings.refused), so a press never throws into React. */
export function useSend(settings: Settings) {
  return (write: BotWrite | null | undefined) => { if (write) void settings.send(write).catch(() => undefined); };
}

/** One of Orca's switches as a row: what it is called, whether it is on, and the change that flips it. */
export function switchRow(settings: Settings, send: (write: BotWrite) => void, name: string, on: boolean, write: BotWrite,
  more: { id?: string; help?: string } = {}): SettingRow {
  return { kind: 'switch', name, on, busy: settings.busy, set: () => send(write), ...more };
}

/** The bot's card: its picture (row 2–4: mascot, color, outfit, upload), its name edited in place (row 1), Share (row 5). */
function BotCard({ tree, read, settings, open, focusName }: {
  tree: TreeBot; read: BotSettingsRead; settings: Settings; open: (page: BotSettingsPage) => void; focusName?: boolean;
}) {
  const { bot } = read;
  const send = useSend(settings);
  const [picking, setPicking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const upload = (picked: File | undefined) => {
    if (!picked) return;
    const reader = new FileReader();
    reader.onload = () => send(pictureWrites.upload(String(reader.result).replace(/^data:[^,]*,/, '')));
    reader.readAsDataURL(picked);
  };
  const mascot = typeof bot.avatar === 'string' && bot.avatar.startsWith('mascot:') ? bot.avatar.slice('mascot:'.length) : null;
  return (
    <div className="fm-bot-settings-identity">
      <div className="fm-bot-settings-identity-head">
        <button type="button" className="fm-bot-settings-picture" aria-label="Picture" aria-expanded={picking}
          data-bot-picture-button="" onClick={() => setPicking(!picking)}>
          <BotAvatar bot={tree} large />
        </button>
        <SettingsText label={label('bots.row.rename')} width="wide" value={bot.name} maxLength={64} autoFocus={focusName} data-bot-name=""
          parse={(text) => text.trim() || undefined}
          save={(name) => { try { send(writes.name(bot, name)); } catch { settings.retry(); } }} />
        <SettingsButton icon={<ShareNetwork aria-hidden="true" />} label={shareActionLabel()} data-bot-share="" onClick={() => open('sharing')} />
      </div>
      {picking ? (
        <div className="fm-bot-settings-picker" data-bot-picker="">
          <div className="fm-bot-settings-swatches" role="radiogroup" aria-label="Mascot">
            {choices.mascots.map((id) => (
              <button key={id} type="button" role="radio" aria-checked={id === mascot} aria-label={id} data-mascot={id}
                className="fm-bot-settings-swatch" onClick={() => send(pictureWrites.mascot(bot, id))}>
                <BotAvatar bot={{ ...tree, avatar: { ...tree.avatar, kind: 'mascot', mascot: id, rim: false } as TreeBot['avatar'] }} />
              </button>
            ))}
          </div>
          <div className="fm-bot-settings-swatches" role="radiogroup" aria-label="Color">
            {choices.pictureColors.map((color) => (
              <button key={color} type="button" role="radio" aria-label={color} data-color={color}
                aria-checked={(bot.avatarColor ?? choices.defaultPictureColor) === color}
                className="fm-bot-settings-swatch fm-bot-settings-color" style={{ background: color }}
                onClick={() => send(pictureWrites.color(bot, color === choices.defaultPictureColor ? null : color))} />
            ))}
          </div>
          <div className="fm-bot-settings-swatches" role="radiogroup" aria-label="Outfit">
            <button type="button" role="radio" aria-checked={!bot.avatarOutfit} className="fm-bot-settings-chip" data-outfit=""
              onClick={() => send(pictureWrites.outfit(bot, null))}>{label('bots.settingsPage.none')}</button>
            {choices.outfits.map((outfit) => (
              <button key={outfit} type="button" role="radio" aria-checked={bot.avatarOutfit === outfit} className="fm-bot-settings-chip"
                data-outfit={outfit} onClick={() => send(pictureWrites.outfit(bot, outfit))}>{outfit}</button>
            ))}
          </div>
          <span><SettingsButton onClick={() => file.current?.click()}>Upload…</SettingsButton></span>
          <input ref={file} type="file" accept="image/png" hidden onChange={(event) => { upload(event.target.files?.[0]); event.target.value = ''; }} />
        </div>
      ) : null}
    </div>
  );
}

/** Delete bot… (row 31): asks first, as Orca's useDeleteBot does, and keeps the folder unless told otherwise. */
function DeleteBot({ read, settings, onDeleted, ask }: { read: BotSettingsRead; settings: Settings; onDeleted: () => void; ask?: boolean }) {
  const [asking, setAsking] = useState(!!ask);
  const [withFolder, setWithFolder] = useState(false);
  const title = label('bots.row.delete');
  return <SettingsGroups groups={[{ id: 'delete', rows: [
    { kind: 'action', id: 'delete', name: title, verb: 'Delete…', icon: <Trash aria-hidden="true" />, tone: 'danger',
      off: asking, data: { 'data-bot-delete': '' }, run: () => setAsking(true) },
    asking && { kind: 'own', id: 'delete-confirm', piece: <SettingsForm label={title} danger humanOnly busy={settings.busy} data-bot-delete-confirm=""
      submit={title} cancel={label('settings.bots.cancel')} onCancel={() => setAsking(false)}
      onSubmit={() => void settings.send(writes.delete(withFolder)).then(onDeleted, () => undefined)}>
      <SettingsNote>Delete {read.bot.name}? Its chats end.</SettingsNote>
      <SettingsSwitchRow label="Also delete its folder" description={`~/.orca/bots/${read.bot.folder ?? ''}`} checked={withFolder}
        onToggle={() => setWithFolder(!withFolder)} />
    </SettingsForm> },
  ] }]} />;
}

function SettingsRoot({ tree, read, settings, open, onDeleted, focus }: {
  tree: TreeBot; read: BotSettingsRead; settings: Settings; open: (page: BotSettingsPage) => void; onDeleted: () => void;
  focus?: BotSettingsPlace['focus'];
}) {
  const send = useSend(settings);
  const { bot } = read;
  const permission = permissionValue(read);
  const row = ({ id, title: name, detail: help, value, page, switch: toggle }: SettingsRow): SettingRow => {
    // row 11: Bound project, Orca's projects or none (standalone)
    if (id === 'project') return { kind: 'picker', id, name, value: bot.projectId ?? '', shown: value ?? '',
      options: [{ value: '', label: label('bots.settingsView.standaloneBot') }, ...(read.projects ?? []).map((project) => ({ value: project.id, label: project.name }))],
      set: (project) => send(writes.project(bot, project || null)) };
    // row 21: Mark items stale after
    if (id === 'items-stale') return { kind: 'picker', id, name: label('bots.settingsView.itemsStale.title'), value: String(bot.itemsStale ?? 5),
      options: choices.itemsStale.map((choice) => ({ value: String(choice.id), label: choice.title })),
      set: (picked) => send(writes.itemsStale(bot, choices.itemsStale.find((choice) => String(choice.id) === picked)!.id)) };
    if (page) return { kind: 'open', id, name, help, open: () => open(page),
      value: id === 'permissions' ? permission.value : id === 'computer' ? label('bots.settingsView.thisComputerDetail')
        : id === 'agent' ? agentLabel(bot.agent) : value,
      mark: id === 'permissions' && permission.isDefault ? <SettingsBadge muted>{label('settings.bots.permissionDefaultShort')}</SettingsBadge> : undefined,
      toggle: toggle && { on: toggle.on, busy: settings.busy, set: () => send(toggle.write) } };
    if (toggle) return switchRow(settings, send, name, toggle.on, toggle.write, { id, help });
    return { kind: 'status', id, name, help, value };
  };
  return (
    <>
      <BotCard tree={tree} read={read} settings={settings} open={open} focusName={focus === 'name'} />
      <SettingsGroups groups={settingsRoot(read).map((group) => ({ id: group.id, title: group.title, rows: group.rows.map(row) }))} />
      <DeleteBot read={read} settings={settings} onDeleted={onDeleted} ask={focus === 'delete'} />
    </>
  );
}

/** The settings view in the bot's panel: a back arrow and the page's title, then the root or one page. */
export function BotSettingsView({ bot, place, revision }: { bot: TreeBot; place: BotSettingsPlace; revision: unknown }) {
  // Orca's botsChanged and the tree: a change made in Orca (or anywhere) shows here.
  const changes = useBotsChanged();
  const settings = useBotSettings<BotSettingsRead>(bot.id, useMemo(() => [revision, changes], [revision, changes]));
  const page = place.page === 'root' ? null : place.page as BotSettingsPage;
  const open = (next: BotSettingsPage) => openBotSettings(bot.id, next);
  const scroll = useRef<HTMLElement>(null);
  useEffect(() => { scroll.current?.scrollTo?.({ top: 0 }); }, [place.page]);
  let body: ReactNode;
  if (!settings.read) {
    body = settings.failed
      ? <SettingsNote>{settings.failed} <SettingsTextButton onClick={settings.retry}>{label('settings.bots.retry')}</SettingsTextButton></SettingsNote>
      : <SettingsNote live>Loading…</SettingsNote>;
  } else if (!page) {
    body = <SettingsRoot tree={bot} read={settings.read} settings={settings} open={open} focus={place.focus}
      onDeleted={() => closeBotSettings(bot.id)} />;
  } else {
    body = <BotSettingsSubpage key={page} page={page} tree={bot} read={settings.read} settings={settings} place={place} />;
  }
  return (
    <SettingsPanel title={page ? pageTitle(page) : label('bots.row.settings').replace(/…$/, '')} scrollRef={scroll} busy={settings.busy}
      back={page ? () => openBotSettings(bot.id, 'root') : undefined} close={() => closeBotSettings(bot.id)}
      notice={settings.refused ? <SettingsNote tone="error" data-bot-refused="">{settings.refused}</SettingsNote> : null} data-bot-settings={place.page}>
      <SettingsSections>{body}</SettingsSections>
    </SettingsPanel>
  );
}
