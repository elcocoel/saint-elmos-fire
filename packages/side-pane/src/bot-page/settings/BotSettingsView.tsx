// A bot's settings view in its right panel, as Orca 1.4.309 shows it (components/bots/settings-view/BotSettingsRoot.tsx,
// BotSettingsSubpage.tsx; packages/orca-bots/lift/ref): the bot's card, then Agent, Project, Schedule, Items, Soul and
// memory, Access, Sharing and Notifications, then Delete bot…; each row opens one of Orca's twelve pages.
//
// Everything on it is Orca's: the groups, rows, values, choices and words come from Fire's model of the view, which runs
// Orca's own code (@elmo/orca-bots, packages/orca-bots/src/settings.ts); every change is Orca's own method, sent by the
// engine as the person over Orca's pairing, and the page reads Orca's record back. Fire keeps nothing of a bot.
// The looks are Fire's: its tokens, its switch, its rows.
//
// Rows drawn here (packages/orca-bots/rows.json): row 1 (name), row 2 (picture), row 3 (picture color), row 4 (outfit),
// row 5 (Share in the header), row 6 and row 7 (Agent row), row 8 (Permissions row), row 9 (Computer row), row 10
// (Active), row 11 (Project), row 12 (Look around switch), row 17 (Memory upkeep switch), row 21 (Items: stale after),
// row 29 (Mute notifications), row 30 (the three notifications), row 31 (Delete bot…). The pages are in
// BotSettingsPages.tsx.
'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, CaretRight, Check, ShareNetwork, Trash, X } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { useBotsChanged } from '@elmo/orca-client/orca-live';
import { closeBotSettings, openBotSettings, useBotSettings, type BotSettingsPlace, type BotSettingsState } from '@elmo/orca-client/bot-settings';
import {
  choices, label, pageTitle, permissionValue, pictureWrites, settingsRoot, shareActionLabel, writes,
  type BotSettingsPage, type BotSettingsRead, type BotWrite, type SettingsRow,
} from '@elmo/orca-bots/generated/bot-settings';
import { PopupMenu, type PopupMenuItem } from '@elmo/ui/PopupMenu';
import { Tooltip } from '@elmo/ui/Tooltip';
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

/** Orca's switch (BotSettingsSwitch) in Fire's look. */
export function SettingSwitch({ on, title, write, settings, disabled }: {
  on: boolean; title: string; write: BotWrite; settings: Settings; disabled?: boolean;
}) {
  const send = useSend(settings);
  return (
    <button type="button" role="switch" className="fm-view-switch" aria-label={title} aria-checked={on}
      aria-disabled={settings.busy || undefined} disabled={disabled} data-setting-switch={title}
      onClick={() => { if (!settings.busy) send(write); }}><span aria-hidden /></button>
  );
}

/** One of Orca's SettingsInsetGroups: its title, then its rows in a card. */
export function SettingsGroup({ title, id, children }: { title?: string; id?: string; children: ReactNode }) {
  return (
    <section className="fm-bot-settings-group" data-settings-group={id}>
      {title ? <h3 className="fm-bot-settings-group-title">{title}</h3> : null}
      <div className="fm-bot-settings-card">{children}</div>
    </section>
  );
}

/** One SettingsInsetRow: a title (and a line under it), a value, and a switch or a caret into its page. */
export function SettingsRowView({ title, detail, value, onOpen, end, id }: {
  title: string; detail?: ReactNode; value?: ReactNode; onOpen?: () => void; end?: ReactNode; id?: string;
}) {
  const text = (
    <span className="fm-bot-settings-row-text">
      <span className="fm-bot-settings-row-title">{title}</span>
      {detail ? <span className="fm-bot-settings-row-detail">{detail}</span> : null}
    </span>
  );
  return (
    <div className="fm-bot-settings-row" data-settings-row={id}>
      {onOpen ? (
        <button type="button" className="fm-bot-settings-row-open" onClick={onOpen} aria-label={value ? `${title}, ${typeof value === 'string' ? value : ''}` : title}>
          {text}
          {value ? <span className="fm-bot-settings-row-value">{value}</span> : null}
          <CaretRight aria-hidden="true" className="fm-bot-settings-caret" />
        </button>
      ) : <>{text}{value ? <span className="fm-bot-settings-row-value">{value}</span> : null}</>}
      {end}
    </div>
  );
}

/** A single choice among Orca's (a radio list): its title, a line under it, a check on the chosen one. */
export function ChoiceList<T extends string | number>({ label: name, items, chosen, onChoose, disabled, humanOnly }: {
  label: string; items: readonly { id: T; title: string; detail?: string; mark?: string }[]; chosen: T | null | undefined;
  onChoose: (id: T) => void; disabled?: boolean; humanOnly?: boolean;
}) {
  return (
    <div className="fm-bot-settings-card" role="radiogroup" aria-label={name} data-surface-human-only={humanOnly ? '' : undefined}>
      {items.map((item) => (
        <button key={String(item.id)} type="button" role="radio" className="fm-bot-settings-choice" aria-checked={item.id === chosen}
          disabled={disabled} data-choice={String(item.id)} onClick={() => { if (item.id !== chosen) onChoose(item.id); }}>
          <span className="fm-bot-settings-row-text">
            <span className="fm-bot-settings-row-title">{item.title}{item.mark ? <span className="fm-bot-settings-badge">{item.mark}</span> : null}</span>
            {item.detail ? <span className="fm-bot-settings-row-detail">{item.detail}</span> : null}
          </span>
          {item.id === chosen ? <Check aria-hidden="true" className="fm-bot-settings-check" /> : null}
        </button>
      ))}
    </div>
  );
}

/** A row whose value is picked from a short menu (Orca's SettingsInsetRow with a Select): Project, Stale after. */
function MenuRow<T>({ title, value, items, chosen, onChoose, id }: {
  title: string; value: string | null | undefined; items: readonly { id: T; title: string }[]; chosen: T | null | undefined;
  onChoose: (id: T) => void; id: string;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const menu: PopupMenuItem[] = items.map((item) => ({
    key: String(item.id), label: item.title, checked: item.id === chosen, action: () => { setOpen(false); onChoose(item.id); },
  }));
  return (
    <div className="fm-bot-settings-row" data-settings-row={id}>
      <button ref={anchor} type="button" className="fm-bot-settings-row-open" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        <span className="fm-bot-settings-row-text"><span className="fm-bot-settings-row-title">{title}</span></span>
        {value ? <span className="fm-bot-settings-row-value">{value}</span> : null}
        <CaretRight aria-hidden="true" className="fm-bot-settings-caret" />
      </button>
      {open && anchor.current ? <PopupMenu anchor={anchor.current} point="bottom-end" label={title} items={menu} singleChoice
        close={() => setOpen(false)} /> : null}
    </div>
  );
}

/** The bot's card: its picture (row 2–4: mascot, color, outfit, upload), its name edited in place (row 1), Share (row 5). */
function BotCard({ tree, read, settings, open, focusName }: {
  tree: TreeBot; read: BotSettingsRead; settings: Settings; open: (page: BotSettingsPage) => void; focusName?: boolean;
}) {
  const { bot } = read;
  const send = useSend(settings);
  const [name, setName] = useState(bot.name);
  const [picking, setPicking] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  // Orca's name on each read of the record (a rename and its undo can land in one read), unless the user is typing.
  useEffect(() => { if (document.activeElement !== nameField.current) setName(bot.name); }, [bot]);
  const saveName = () => {
    const next = name.trim();
    if (!next || next === bot.name) { setName(bot.name); return; }
    try { send(writes.name(bot, next)); } catch (error) { settings.retry(); setName(bot.name); void error; }
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => send(pictureWrites.upload(String(reader.result).replace(/^data:[^,]*,/, '')));
    reader.readAsDataURL(file);
  };
  const shareLabel = shareActionLabel();
  const mascot = typeof bot.avatar === 'string' && bot.avatar.startsWith('mascot:') ? bot.avatar.slice('mascot:'.length) : null;
  return (
    <div className="fm-bot-settings-identity">
      <div className="fm-bot-settings-identity-head">
        <button type="button" className="fm-bot-settings-picture" aria-label="Picture" aria-expanded={picking}
          data-bot-picture-button="" onClick={() => setPicking(!picking)}>
          <BotAvatar bot={tree} large />
        </button>
        <input ref={nameField} className="fm-bot-settings-name" aria-label={label('bots.row.rename')} value={name} maxLength={64} autoFocus={focusName}
          data-bot-name="" onChange={(event) => setName(event.target.value)} onBlur={saveName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
            if (event.key === 'Escape') { setName(bot.name); (event.target as HTMLInputElement).blur(); }
          }} />
        <Tooltip label={shareLabel} side="bottom">
          <button type="button" className="fm-ws-action" aria-label={shareLabel} data-bot-share="" onClick={() => open('sharing')}>
            <ShareNetwork aria-hidden="true" />
          </button>
        </Tooltip>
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
          <label className="fm-bot-button fm-bot-settings-upload">
            Upload…
            <input type="file" accept="image/png" hidden onChange={(event) => upload(event.target.files?.[0])} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** Delete bot… (row 31): asks first, as Orca's useDeleteBot does, and keeps the folder unless told otherwise. */
function DeleteBot({ read, settings, onDeleted, ask }: { read: BotSettingsRead; settings: Settings; onDeleted: () => void; ask?: boolean }) {
  const [asking, setAsking] = useState(!!ask);
  const [withFolder, setWithFolder] = useState(false);
  const remove = () => void settings.send(writes.delete(withFolder)).then(onDeleted, () => undefined);
  if (!asking) {
    return (
      <button type="button" className="fm-bot-button fm-bot-button--ghost fm-bot-settings-danger" data-bot-delete=""
        onClick={() => setAsking(true)}><Trash aria-hidden="true" />{label('bots.settingsView.deleteBot')}</button>
    );
  }
  return (
    <div className="fm-bot-settings-card fm-bot-settings-confirm" role="alertdialog" aria-label={label('bots.row.delete')}>
      <p className="fm-bot-note">Delete {read.bot.name}? Its chats end.</p>
      <SettingsRowView title="Also delete its folder" detail={`~/.orca/bots/${read.bot.folder ?? ''}`}
        end={<button type="button" role="switch" className="fm-view-switch" aria-label="Also delete its folder" aria-checked={withFolder}
          onClick={() => setWithFolder(!withFolder)}><span aria-hidden /></button>} />
      <div className="fm-bot-settings-actions">
        <button type="button" className="fm-bot-button fm-bot-button--ghost" onClick={() => setAsking(false)}>{label('settings.bots.cancel')}</button>
        <button type="button" className="fm-bot-button fm-bot-settings-danger" data-bot-delete-confirm="" onClick={remove}>{label('bots.row.delete')}</button>
      </div>
    </div>
  );
}

function SettingsRoot({ tree, read, settings, open, onDeleted, focus }: {
  tree: TreeBot; read: BotSettingsRead; settings: Settings; open: (page: BotSettingsPage) => void; onDeleted: () => void;
  focus?: BotSettingsPlace['focus'];
}) {
  const send = useSend(settings);
  const { bot } = read;
  const permission = permissionValue(read);
  const projects = read.projects ?? [];
  const rowView = (row: SettingsRow) => {
    if (row.id === 'project') {
      // row 11: Bound project, Orca's projects or none (standalone)
      return <MenuRow key={row.id} id={row.id} title={row.title}
        value={projects.find((project) => project.id === bot.projectId)?.name ?? row.value}
        chosen={bot.projectId ?? ''} items={[{ id: '', title: label('bots.settingsView.standaloneBot') }, ...projects.map((p) => ({ id: p.id, title: p.name }))]}
        onChoose={(id) => send(writes.project(bot, id || null))} />;
    }
    if (row.id === 'items-stale') {
      // row 21: Mark items stale after
      return <MenuRow key={row.id} id={row.id} title={label('bots.settingsView.itemsStale.title')} value={row.value}
        chosen={bot.itemsStale ?? 5} items={choices.itemsStale} onChoose={(id) => send(writes.itemsStale(bot, id))} />;
    }
    const value = row.id === 'permissions'
      ? (permission.isDefault ? <><span className="fm-bot-settings-badge">{label('settings.bots.permissionDefaultShort')}</span>{permission.value}</> : permission.value)
      : row.id === 'computer' ? label('bots.settingsView.thisComputerDetail')
        : row.id === 'agent' ? agentLabel(bot.agent) : row.value;
    return <SettingsRowView key={row.id} id={row.id} title={row.title} detail={row.detail} value={value}
      onOpen={row.page ? () => open(row.page!) : undefined}
      end={row.switch ? <SettingSwitch on={row.switch.on} title={row.title} write={row.switch.write} settings={settings} /> : undefined} />;
  };
  return (
    <>
      <BotCard tree={tree} read={read} settings={settings} open={open} focusName={focus === 'name'} />
      {settingsRoot(read).map((group) => (
        <SettingsGroup key={group.id} id={group.id} title={group.title}>{group.rows.map(rowView)}</SettingsGroup>
      ))}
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
  const title = page ? pageTitle(page) : label('bots.row.settings').replace(/…$/, '');
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => { scroll.current?.scrollTo?.({ top: 0 }); }, [place.page]);
  let body: ReactNode;
  if (!settings.read) {
    body = settings.failed
      ? <p className="fm-bot-note">{settings.failed} <button type="button" className="fm-bot-link" onClick={settings.retry}>{label('settings.bots.retry')}</button></p>
      : <p className="fm-bot-note" role="status">Loading…</p>;
  } else if (!page) {
    body = <SettingsRoot tree={bot} read={settings.read} settings={settings} open={open} focus={place.focus}
      onDeleted={() => closeBotSettings(bot.id)} />;
  } else {
    body = <BotSettingsSubpage key={page} page={page} tree={bot} read={settings.read} settings={settings} place={place} />;
  }
  return (
    <div className="fm-bot-settings" data-bot-settings={place.page} aria-busy={settings.busy || undefined}>
      <div className="fm-bot-settings-head">
        <Tooltip label={page ? 'Back' : 'Close settings'} side="bottom">
          <button type="button" className="fm-ws-action" aria-label={page ? 'Back' : 'Close settings'} data-bot-settings-back=""
            onClick={() => (page ? openBotSettings(bot.id, 'root') : closeBotSettings(bot.id))}>
            {page ? <ArrowLeft aria-hidden="true" /> : <X aria-hidden="true" />}
          </button>
        </Tooltip>
        <h2 className="fm-bot-settings-title">{title}</h2>
      </div>
      {settings.refused ? <p className="fm-bot-settings-refused" role="alert" data-bot-refused="">{settings.refused}</p> : null}
      <div className="fm-bot-settings-scroll" ref={scroll}>{body}</div>
    </div>
  );
}
