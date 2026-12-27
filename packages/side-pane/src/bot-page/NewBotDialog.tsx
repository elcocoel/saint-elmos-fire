// New bot, as Orca 1.4.309 makes one (NewBotDialog.tsx and the parts it opens: NewBotPictureButton, BotPicturePicker,
// NewBotPurposeField, BotRunsOnPicker, BotAgentLaunchPicker, BotProjectPicker, NewBotDialogFooter), step for step in
// Fire's tokens: the same fields in the same order, the same defaults, checks and words, and the same bots.create.
// What it sends and every rule behind it is Orca's own code (@elmo/orca-bots, src/new-bot.ts); this file draws it.
//
// Not here, because Fire doesn't offer them yet: Template, Generate a picture, Custom color, other hosts, and a project
// added from the picker. Every write is the user's own (writeBot: the window command bots.change, userOnly).
'use client';

import { createPortal, flushSync } from 'react-dom';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  CaretDown, CaretLeft, CaretRight, Check, CoatHanger, Desktop, ImageSquare, MagnifyingGlass, PencilSimple, Plus, Robot,
  ShieldCheck, SpinnerGap, X,
} from '@phosphor-icons/react';
import { useAskAgain } from '@elmo/orca-client/ask-again';
import { readNewBot, readNewBotModels, writeBot } from '@elmo/orca-client/bot-settings';
import {
  NEW_BOT, agentPermissions, agentSetup, blocked, chatDefaultAgent, chatDefaultChosen, createErrorMessage, createWrite,
  colorName, firstPicture, hostLabel, hostProjects, outfitName, label, newBotBlocks, permissionLabel, pictureBand, picturePng, pictureTile,
  type NewBotAgentPick, type NewBotForm, type NewBotModel, type NewBotRead, type NewBotPicture,
} from '@elmo/orca-bots/generated/bot-settings';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { useDismiss } from '@elmo/ui/dismiss';
import { focusOpened, pressedByFinger } from '@elmo/ui/finger-focus';
import { appleKeyboard } from '@elmo/ui/client-platform';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { BotAvatar } from './BotAvatar';
import { agentLabel } from './settings/BotSettingsView';

/** The bot Orca made: its id and its Home chat (bots.create's answer). */
export type CreatedBot = { id: string; name: string; chatSessionId: string | null };

export function NewBotDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (bot: CreatedBot) => void }) {
  const title = useId();
  const frame = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [opened] = useState(() => firstPicture());
  const [draft, setDraft] = useState<NewBotForm>(() => ({ name: '', purpose: '', picture: opened, pick: null, projectId: null }));
  const [read, setRead] = useState<NewBotRead | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [creating, setCreating] = useState(false);
  const [reading, setReading] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [intakeSaid, setIntakeSaid] = useState<string | null>(null);
  const [open, setOpen] = useState<'picture' | 'host' | 'agent' | 'project' | null>(null);
  useEffect(() => {
    let live = true;
    void readNewBot<NewBotRead>().then((answer) => { if (live) setRead(answer); }, () => undefined);
    return () => { live = false; };
  }, []);
  useAskAgain(read && !read.agentChoices?.agents.length ? 'new-bot' : null, () => readNewBot<NewBotRead>(), setRead);
  // Closing never asks: Orca's New bot closes on Escape, ×, or a press outside, with nothing kept.
  useDismiss(true, () => { if (!creating) onClose(); }, [frame]);
  const change = (next: Partial<NewBotForm>) => { setDraft((was) => ({ ...was, ...next })); setSaid(null); };
  const blocks = newBotBlocks(draft, read);
  const shownBlocks = submitted ? blocks : null;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (creating) return;
    if (blocked(blocks) || reading) {
      // Drawn now for a finger, whose field must take the cursor inside the touch (@elmo/ui/finger-focus).
      if (pressedByFinger()) flushSync(() => setSubmitted(true)); else setSubmitted(true);
      focusOpened(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    let made: ReturnType<typeof createWrite>;
    try { made = createWrite(draft, read); } catch (error) { setSaid((error as Error).message); return; }
    setCreating(true);
    let bot: CreatedBot | null = null;
    try {
      const answer = await writeBot(null, made.write) as { bot?: { id?: string; name?: string; chatSessionId?: string | null } } | null;
      const id = answer?.bot?.id;
      if (id) {
        bot = { id, name: answer?.bot?.name ?? draft.name.trim(), chatSessionId: answer?.bot?.chatSessionId ?? null };
        // The upload is saved once the bot exists (use-new-bot-picture saveUpload); the bot keeps its mascot if refused.
        if (made.upload) await writeBot(id, { method: 'bots.avatar.upload', params: { png: made.upload } }).catch(() => undefined);
      }
    } catch (error) {
      setCreating(false);
      setSaid(createErrorMessage((error as Error).message));
      return;
    }
    setCreating(false);
    if (!bot) return;
    onClose();
    onCreated(bot);
  };
  // ⌘↩ (Ctrl+Enter off a Mac) creates from any field, as the footer's Create says.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (appleKeyboard() ? event.metaKey : event.ctrlKey) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };
  const take = (blob: Blob | null | undefined) => {
    if (!blob) return;
    setReading(true);
    setIntakeSaid(null);
    picturePng(blob).then((png) => change({ picture: { ...draft.picture, upload: png } }),
      (error: Error) => setIntakeSaid(error.message)).finally(() => setReading(false));
  };

  const tile = pictureTile(draft.picture);
  const nameMissing = !!shownBlocks?.name;
  const count = draft.purpose.length;
  const purposeTooLong = !!shownBlocks?.purposeTooLong || count > NEW_BOT.purposeMax;
  return createPortal(<div className="fm-backdrop">
    <div className="fm-window fm-new-bot" role="dialog" aria-modal="true" aria-labelledby={title} data-surface-human-only=""
      data-new-bot="" ref={frame} style={{ '--fm-new-bot-band': pictureBand(draft.picture) } as React.CSSProperties}
      onPaste={(event) => take(Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/')))}>
      <SurfaceHead id={title} title={label('bots.new.title')} icon={<Robot aria-hidden />} onClose={() => { if (!creating) onClose(); }} />
      <form ref={form} className="fm-window-body fm-new-bot-body" onSubmit={(event) => void submit(event)} onKeyDown={onKey} noValidate>
        <div className="fm-new-bot-head">
          <span className="fm-new-bot-picture">
            {draft.picture.upload
              ? <span className="fm-bot-avatar fm-new-bot-tile"><img src={`data:image/png;base64,${draft.picture.upload}`} alt="" /></span>
              : <span className="fm-new-bot-tile-wrap"><BotAvatar large bot={{ id: 'new', name: draft.name || '?', avatar: { kind: 'mascot', ...tile } as never }} /></span>}
            <button type="button" className="fm-new-bot-pencil" aria-label={label('bots.new.changePicture')} aria-expanded={open === 'picture'}
              data-new-bot-picture="" disabled={creating} onClick={() => setOpen(open === 'picture' ? null : 'picture')}>
              <PencilSimple aria-hidden />
            </button>
            {open === 'picture' ? (
              <PicturePicker picture={draft.picture} onChange={(picture) => change({ picture })} onFile={take}
                said={intakeSaid} onClose={() => setOpen(null)} />
            ) : null}
          </span>
          <span className="fm-new-bot-name-field">
            <input className="fm-new-bot-name" autoFocus value={draft.name} maxLength={NEW_BOT.nameMax} disabled={creating}
              placeholder={label('bots.new.name')} aria-label={label('bots.new.name')} aria-invalid={nameMissing || undefined}
              data-new-bot-name="" onChange={(event) => change({ name: event.target.value })} />
            {nameMissing ? <span className="fm-new-bot-error" role="alert">{label('bots.new.validation.addName')}</span> : null}
          </span>
        </div>
        <span className="fm-new-bot-purpose-field">
          <textarea className="fm-new-bot-purpose" rows={5} value={draft.purpose} disabled={creating}
            placeholder={label('bots.new.purposePlaceholder')} aria-label={label('bots.new.purposeLabel')}
            aria-invalid={purposeTooLong || undefined} data-new-bot-purpose=""
            onChange={(event) => change({ purpose: event.target.value })} />
          {purposeTooLong ? (
            <span className="fm-new-bot-error" role="alert">{label('bots.new.validation.identityTooLong')} · {count}/{NEW_BOT.purposeMax}</span>
          ) : count >= NEW_BOT.purposeCounterFrom ? (
            <span className="fm-new-bot-count" data-new-bot-count="">{count}/{NEW_BOT.purposeMax}</span>
          ) : null}
        </span>
        <div className="fm-new-bot-runs">
          <HostField read={read} open={open === 'host'} onOpen={(next) => setOpen(next ? 'host' : null)} disabled={creating} />
          <AgentField read={read} pick={draft.pick} blocks={shownBlocks?.agents ?? null} disabled={creating}
            open={open === 'agent'} onOpen={(next) => setOpen(next ? 'agent' : null)} onPick={(pick) => change({ pick })} />
        </div>
        <ProjectField read={read} projectId={draft.projectId} disabled={creating} open={open === 'project'}
          onOpen={(next) => setOpen(next ? 'project' : null)} onPick={(projectId) => change({ projectId })} />
        {said ? <p className="fm-new-bot-error" role="alert" data-new-bot-said="">{said}</p> : null}
        <footer className="fm-window-actions fm-new-bot-footer">
          <button type="submit" className="fm-overlay-control fm-overlay-control--primary fm-new-bot-create" data-new-bot-create=""
            disabled={creating} aria-busy={creating || undefined}>
            {creating ? <SpinnerGap className="fm-status-spin" aria-hidden /> : null}
            {label('bots.new.create')}
            <kbd className="fm-new-bot-keys" data-key-hint="" aria-hidden>{appleKeyboard() ? '⌘↩' : 'Ctrl ↩'}</kbd>
          </button>
        </footer>
      </form>
    </div>
  </div>, document.body);
}

/** The picture's popover (BotPicturePicker, new bot): the mascots one by one, the tile's color, the outfit, an upload. */
function PicturePicker({ picture, onChange, onFile, said, onClose }: {
  picture: NewBotPicture; onChange: (picture: NewBotPicture) => void; onFile: (file: Blob | undefined) => void;
  said: string | null; onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [outfits, setOutfits] = useState(false);
  useDismiss(true, onClose, [panel, '[data-new-bot-picture]']);
  const total = NEW_BOT.mascots.length;
  const at = (offset: number) => (picture.mascot + offset + total) % total;
  const show = (mascot: number) => onChange({ ...picture, mascot, upload: null });
  const face = (mascot: number, large = false) => (
    <BotAvatar large={large} bot={{ id: 'new', name: '?', avatar: { kind: 'mascot', ...pictureTile({ ...picture, mascot }) } as never }} />
  );
  return (
    <div className="fm-popover fm-new-bot-picker" ref={panel} role="dialog" aria-label={label('bots.new.picture')} data-new-bot-picker="">
      <div className="fm-new-bot-carousel">
        <button type="button" className="fm-ws-action" aria-label={label('bots.new.previousPicture')} data-new-bot-mascot-step="-1"
          onClick={() => show(at(-1))}><CaretLeft aria-hidden /></button>
        <button type="button" className="fm-new-bot-side" tabIndex={-1} aria-hidden onClick={() => show(at(-1))}>{face(at(-1), true)}</button>
        <span className="fm-new-bot-face" aria-label={label('bots.new.pictureMascot', { n: picture.mascot + 1, total })}
          role="img" data-new-bot-mascot={NEW_BOT.mascots[picture.mascot]}>
          {picture.upload ? <span className="fm-bot-avatar fm-new-bot-tile"><img src={`data:image/png;base64,${picture.upload}`} alt="" /></span> : face(picture.mascot, true)}
          <button type="button" className="fm-new-bot-pencil" aria-label={label('bots.new.pictureOutfit')} aria-expanded={outfits}
            data-new-bot-outfits="" onClick={() => setOutfits(!outfits)}><CoatHanger aria-hidden /></button>
        </span>
        <button type="button" className="fm-new-bot-side" tabIndex={-1} aria-hidden onClick={() => show(at(1))}>{face(at(1), true)}</button>
        <button type="button" className="fm-ws-action" aria-label={label('bots.new.nextPicture')} data-new-bot-mascot-step="1"
          onClick={() => show(at(1))}><CaretRight aria-hidden /></button>
      </div>
      {outfits ? (
        <div className="fm-bot-settings-swatches" role="radiogroup" aria-label={label('bots.new.pictureOutfit')}>
          <button type="button" role="radio" aria-checked={!picture.outfit} className="fm-bot-settings-chip" data-new-bot-outfit=""
            onClick={() => onChange({ ...picture, outfit: null })}>{outfitName(null)}</button>
          {NEW_BOT.outfits.map((outfit) => (
            <button key={outfit} type="button" role="radio" aria-checked={picture.outfit === outfit} className="fm-bot-settings-chip"
              data-new-bot-outfit={outfit} onClick={() => onChange({ ...picture, outfit })}>{outfitName(outfit)}</button>
          ))}
        </div>
      ) : null}
      <div className="fm-bot-settings-swatches" role="radiogroup" aria-label={label('bots.new.pictureColor')}>
        {NEW_BOT.colors.map((color) => (
          <button key={color} type="button" role="radio" aria-label={colorName(color)} data-new-bot-color={color}
            aria-checked={(picture.color ?? NEW_BOT.defaultColor) === color}
            className="fm-bot-settings-swatch fm-bot-settings-color" style={{ background: color }}
            onClick={() => onChange({ ...picture, color: color === NEW_BOT.defaultColor ? null : color })} />
        ))}
      </div>
      <label className="fm-bot-button fm-new-bot-upload">
        <ImageSquare aria-hidden />{label('bots.new.upload')}
        <input type="file" accept={NEW_BOT.accept} hidden data-new-bot-upload=""
          onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ''; }} />
      </label>
      <span className="fm-bot-note" data-key-hint={said ? undefined : ''}>{said ?? label('bots.new.pasteHint', { shortcut: appleKeyboard() ? '⌘V' : 'Ctrl+V' })}</span>
    </div>
  );
}

function Field({ label: name, children, error }: { label: string; children: ReactNode; error?: string | null }) {
  return (
    <div className="fm-new-bot-field">
      <span className="fm-new-bot-label">{name}</span>
      {children}
      {error ? <span className="fm-new-bot-error" role="alert">{error}</span> : null}
    </div>
  );
}

/** Host (BotRunsOnPicker): where the bot runs. Fire is paired with this machine's Orca, so it offers that one host. */
function HostField({ read, open, onOpen, disabled }: { read: NewBotRead | null; open: boolean; onOpen: (open: boolean) => void; disabled: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useDismiss(open, () => onOpen(false), [panel, '[data-new-bot-host]']);
  const name = hostLabel(read);
  return (
    <Field label={label('bots.new.computer')}>
      <span className="fm-new-bot-menu-anchor">
        <button type="button" className="fm-picker-trigger fm-new-bot-trigger" aria-haspopup="menu" aria-expanded={open}
          data-new-bot-host="" disabled={disabled} onClick={() => onOpen(!open)}>
          <Desktop aria-hidden /><span className="fm-picker-trigger-label">{name}</span><CaretDown className="fm-picker-chevron" aria-hidden />
        </button>
        {open ? (
          <div className="fm-popover fm-new-bot-menu" ref={panel} role="menu">
            <button type="button" role="menuitemradio" aria-checked className="fm-overlay-item" onClick={() => onOpen(false)}>
              <Desktop aria-hidden /><span className="fm-overlay-item-name">{name}</span><Check aria-hidden />
            </button>
          </div>
        ) : null}
      </span>
    </Field>
  );
}

/** Agent (BotAgentLaunchPicker with Chat default first): the agent, its model, effort and Fast, and its permission. */
function AgentField({ read, pick, blocks, disabled, open, onOpen, onPick }: {
  read: NewBotRead | null; pick: NewBotAgentPick; blocks: 'none' | 'finding' | null; disabled: boolean;
  open: boolean; onOpen: (open: boolean) => void; onPick: (pick: NewBotAgentPick) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const effortLabel = useId();
  const [query, setQuery] = useState('');
  const [models, setModels] = useState<Record<string, NewBotModel[] | 'loading' | 'failed'>>({});
  useDismiss(open, () => onOpen(false), [panel, '[data-new-bot-agent]']);
  const agents = read?.agentChoices?.agents ?? [];
  const setup = agentSetup(read, pick);
  const chosenDefault = chatDefaultChosen(read, pick);
  const shownAgent = setup.agent;
  const current = typeof pick === 'object' && pick ? pick : null;
  useEffect(() => {
    if (!open || !shownAgent || models[shownAgent]) return;
    setModels((was) => ({ ...was, [shownAgent]: 'loading' }));
    void readNewBotModels<NewBotModel>(shownAgent).then(
      (list) => setModels((was) => ({ ...was, [shownAgent]: list })),
      () => setModels((was) => ({ ...was, [shownAgent]: 'failed' })));
  }, [open, shownAgent, models]);
  const list = Array.isArray(models[shownAgent]) ? models[shownAgent] as NewBotModel[] : [];
  const model = list.find((entry) => entry.id === (setup.launch?.model ?? '')) ?? list.find((entry) => entry.isDefault) ?? null;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => terms.every((term) => text.toLowerCase().includes(term));
  const railAgents = agents.filter((agent) => !terms.length || matches(`${agent} ${agentLabel(agent)}`)
    || (agent === shownAgent && list.some((entry) => matches(`${entry.id} ${entry.label}`))));
  const shownModels = list.filter((entry) => !terms.length || matches(`${entry.id} ${entry.label}`) || matches(agentLabel(shownAgent)));
  const permissions = agentPermissions(read, shownAgent);
  const permission = setup.permissionMode ?? null;
  const [permissionMenu, setPermissionMenu] = useState(false);
  const choose = (next: Partial<Exclude<NewBotAgentPick, null | 'chat-default'>>) =>
    onPick({ agent: shownAgent, ...(current?.agent === shownAgent ? current : {}), ...next });

  const fieldText = blocks === 'none' || (read && !agents.length) ? label('bots.new.validation.noAgents')
    : !read || !read.agentChoices ? label('bots.new.validation.findingAgents')
      : chosenDefault ? label('bots.new.chatDefault')
        : setup.launch?.model ? `${agentLabel(shownAgent)} · ${list.find((entry) => entry.id === setup.launch?.model)?.label ?? setup.launch.model}`
          : agentLabel(shownAgent);
  const error = blocks === 'none' ? label('bots.new.validation.noAgentsAvailable') : blocks === 'finding' ? label('bots.new.validation.findingAgents') : null;
  const usable = !!read?.agentChoices && agents.length > 0;
  return (
    <Field label={label('bots.new.agent')} error={error}>
      <span className="fm-new-bot-menu-anchor">
        <button type="button" className="fm-picker-trigger fm-new-bot-trigger" aria-haspopup="dialog" aria-expanded={open}
          aria-invalid={!!blocks || undefined} data-new-bot-agent="" data-chat-default={chosenDefault && usable ? '' : undefined}
          disabled={disabled} onClick={() => { if (usable) onOpen(!open); }}>
          {chosenDefault || !usable ? <span className="fm-new-bot-dot" aria-hidden /> : <AgentIcon agent={shownAgent} />}
          <span className="fm-picker-trigger-label">{fieldText}</span>
          {usable ? <CaretDown className="fm-picker-chevron" aria-hidden /> : null}
        </button>
        {open ? (
          <div className="fm-popover fm-new-bot-agent-menu" ref={panel} role="dialog" aria-label={label('bots.new.agent')} data-new-bot-agent-menu="">
            <button type="button" role="menuitemradio" aria-checked={chosenDefault} className="fm-overlay-item fm-new-bot-chat-default"
              data-new-bot-chat-default="" onClick={() => { onPick('chat-default'); onOpen(false); }}>
              <span className="fm-new-bot-dot" aria-hidden /><span className="fm-overlay-item-name">{label('bots.new.chatDefault')}</span>
              {chosenDefault ? <Check aria-hidden /> : null}
            </button>
            <label className="fm-model-search">
              <MagnifyingGlass aria-hidden />
              <input type="search" value={query} placeholder={label('agentPicker.searchAllModelsAndAgentsPlaceholder')}
                aria-label={label('agentPicker.searchAllModelsAndAgentsPlaceholder')} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <div className="fm-new-bot-agent-grid">
              <div className="fm-new-bot-rail" role="radiogroup" aria-label={label('bots.new.agent')}>
                {railAgents.map((agent) => (
                  <button key={agent} type="button" role="radio" aria-checked={agent === shownAgent} aria-label={agentLabel(agent)}
                    title={agentLabel(agent)} className="fm-overlay-item fm-new-bot-rail-item" data-new-bot-agent-choice={agent}
                    onClick={() => onPick(agent === chatDefaultAgent(read) ? 'chat-default' : { agent })}>
                    <AgentIcon agent={agent} />
                  </button>
                ))}
              </div>
              <div className="fm-model-list fm-new-bot-models" role="radiogroup" aria-label={agentLabel(shownAgent)}
                aria-busy={models[shownAgent] === 'loading' || undefined}>
                {shownModels.map((entry) => (
                  <button key={entry.id} type="button" role="radio" aria-checked={entry.id === model?.id} className="fm-model-item"
                    data-new-bot-model={entry.id} onClick={() => choose({ model: entry.id, effort: undefined, fastMode: undefined })}>
                    <span className="fm-model-item-body"><span className="fm-model-item-label">{entry.label}</span></span>
                    <span className="fm-model-item-check" aria-hidden>{entry.id === model?.id ? <Check /> : null}</span>
                  </button>
                ))}
              </div>
              <div className="fm-new-bot-options">
                {model && model.efforts.length ? (
                  <div className="fm-new-bot-efforts" role="radiogroup" aria-labelledby={effortLabel}>
                    <span id={effortLabel} className="fm-overlay-label">{label('components.native-chat.composer.effort')}</span>
                    {[{ value: '', label: label('settings.bots.permissionDefaultShort') }, ...model.efforts].map((level) => {
                      const on = (current?.effort ?? '') === level.value;
                      return (
                        <button key={level.value || 'default'} type="button" role="radio" aria-checked={on} className="fm-model-item"
                          data-new-bot-effort={level.value} onClick={() => choose({ model: model.id, effort: level.value || undefined })}>
                          <span className="fm-model-item-body"><span className="fm-model-item-label">{level.label}</span></span>
                          <span className="fm-model-item-check" aria-hidden>{on ? <Check /> : null}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {model?.supportsFastMode ? (
                  <div className="fm-new-bot-fast">
                    <span>{label('components.native-chat.composer.optionValue.fast')}</span>
                    <button type="button" role="switch" aria-checked={!!current?.fastMode} className="fm-view-switch"
                      aria-label={label('components.native-chat.composer.fastMode')} data-new-bot-fast=""
                      onClick={() => choose({ model: model.id, fastMode: !current?.fastMode || undefined })}><span aria-hidden /></button>
                  </div>
                ) : null}
              </div>
            </div>
            {permissions.modes.length ? (
              <div className="fm-new-bot-permissions">
                <span className="fm-overlay-label">{label('settings.agents.rowPermissions')}</span>
                <span className="fm-new-bot-menu-anchor">
                  <button type="button" className="fm-picker-trigger" aria-haspopup="menu" aria-expanded={permissionMenu}
                    data-new-bot-permission="" onClick={() => setPermissionMenu(!permissionMenu)}>
                    {permission ? null : <span className="fm-new-bot-badge">{label('settings.bots.permissionDefaultShort')}</span>}
                    <ShieldCheck aria-hidden />
                    <span className="fm-picker-trigger-label">
                      {permission ? permissionLabel(permission) : permissions.defaultMode ? permissionLabel(permissions.defaultMode)
                        : label('settings.agents.permissionOwnShort')}
                    </span>
                    <CaretDown className="fm-picker-chevron" aria-hidden />
                  </button>
                  {permissionMenu ? (
                    <div className="fm-popover fm-new-bot-menu fm-new-bot-menu--up" role="menu">
                      <button type="button" role="menuitemradio" aria-checked={!permission} className="fm-overlay-item"
                        data-new-bot-permission-choice="" onClick={() => { choose({ permissionMode: undefined }); setPermissionMenu(false); }}>
                        <span className="fm-new-bot-badge">{label('settings.bots.permissionDefaultShort')}</span>
                        <span className="fm-overlay-item-name">{permissions.defaultMode ? permissionLabel(permissions.defaultMode) : label('settings.agents.permissionOwnShort')}</span>
                        {!permission ? <Check aria-hidden /> : null}
                      </button>
                      {permissions.modes.map((mode) => (
                        <button key={mode} type="button" role="menuitemradio" aria-checked={permission === mode} className="fm-overlay-item"
                          data-new-bot-permission-choice={mode} onClick={() => { choose({ permissionMode: mode }); setPermissionMenu(false); }}>
                          <span className="fm-overlay-item-name">{permissionLabel(mode)}</span>
                          {permission === mode ? <Check aria-hidden /> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </span>
    </Field>
  );
}

/** Link to a project (BotProjectPicker): this host's projects by name, None (standalone), and the linked one's chip. */
function ProjectField({ read, projectId, disabled, open, onOpen, onPick }: {
  read: NewBotRead | null; projectId: string | null; disabled: boolean; open: boolean;
  onOpen: (open: boolean) => void; onPick: (projectId: string | null) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  useDismiss(open, () => onOpen(false), [panel, '[data-new-bot-project]']);
  const projects = useMemo(() => hostProjects(read), [read]);
  const linked = projects.find((project) => project.id === projectId) ?? null;
  const shown = projects.filter((project) => project.displayName.toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (id: string | null) => { onPick(id); onOpen(false); setQuery(''); };
  return (
    <span className="fm-new-bot-menu-anchor fm-new-bot-project">
      {linked ? (
        <span className="fm-new-bot-chip" data-new-bot-project-chip={linked.id}>
          <button type="button" className="fm-new-bot-chip-name" data-new-bot-project="" disabled={disabled} onClick={() => onOpen(!open)}>
            <span className="fm-new-bot-dot" style={{ background: linked.badgeColor }} aria-hidden />{linked.displayName}
          </button>
          <button type="button" className="fm-ws-action" aria-label={label('bots.new.removeProject')} data-new-bot-project-remove=""
            disabled={disabled} onClick={() => onPick(null)}><X aria-hidden /></button>
        </span>
      ) : (
        <button type="button" className="fm-new-bot-link" aria-haspopup="dialog" aria-expanded={open} data-new-bot-project=""
          disabled={disabled} onClick={() => onOpen(!open)}>
          <Plus aria-hidden />{label('bots.new.linkProject')}
        </button>
      )}
      {open ? (
        <div className="fm-popover fm-new-bot-menu" ref={panel} role="dialog" aria-label={label('bots.new.linkProject')} data-new-bot-project-menu="">
          <label className="fm-model-search">
            <MagnifyingGlass aria-hidden />
            <input type="search" autoFocus value={query} placeholder={label('bots.new.searchProjects')}
              aria-label={label('bots.new.searchProjects')} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div role="menu">
            <button type="button" role="menuitemradio" aria-checked={!linked} className="fm-overlay-item" data-new-bot-project-choice=""
              onClick={() => pick(null)}>
              <span className="fm-overlay-item-name">{label('bots.new.projectStandalone')}</span>{!linked ? <Check aria-hidden /> : null}
            </button>
            {shown.map((project) => (
              <button key={project.id} type="button" role="menuitemradio" aria-checked={project.id === linked?.id} className="fm-overlay-item"
                data-new-bot-project-choice={project.id} onClick={() => pick(project.id)}>
                <span className="fm-new-bot-dot" style={{ background: project.badgeColor }} aria-hidden />
                <span className="fm-overlay-item-name">{project.displayName}</span>{project.id === linked?.id ? <Check aria-hidden /> : null}
              </button>
            ))}
            {query.trim() && !shown.length ? <span className="fm-bot-note">{label('bots.new.noProjectsMatch')}</span> : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}
