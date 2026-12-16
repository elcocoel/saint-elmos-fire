import { loadShortcutState } from '@elmo/ui/shortcuts';
import { useCommand, useKeyCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { PaneFileDrop } from '@elmo/composer-voice/PaneFileDrop';
import { ActiveFoot, LivePane, useFloorVM } from '@elmo/composer-voice/ChatFloor';
import { hudTranscriptHeight } from './layout';
import { createPortal } from 'react-dom';
import { Microphone, ArrowCounterClockwise, ArrowsIn, Waveform } from '@phosphor-icons/react';
import { chatAtOpen, hudTarget, hudTargetUrl, type HudProfileAdapter, type HudTarget } from './chat-route';
import { HOLD, motion, recentActivity } from './timing';
import { useHudClickThrough } from './click-through';
import { HUD_RESIZE_DIRECTIONS, useHudResizeHandle } from './resize-handle';
import { useHudComposerDrag } from './composer-drag';
import { writeDraft } from '@elmo/composer-voice/draft-keeper';
import { useSelectedDraft } from '@elmo/composer-voice/draft-store';
import { useFullscreenApp, useHudEdge, useHudMaterial } from './window-state';
import { hudSubmit, type HudAdmissionAdapter } from './turn-context';
import { hudMessage, shell } from './shell';
import { ChatPicker } from './ChatPicker';
import { hudLive } from './timing';

const editorFocused = () => document.hasFocus() && !!document.activeElement?.matches('.hud-bar textarea');

export function Hud({ admission, profiles }: { admission?: HudAdmissionAdapter; profiles?: HudProfileAdapter }) {
  const [routeError, setRouteError] = useState('');
  // The HUD keeps the voice while it is open (door-lease.ts).
  const vm = useFloorVM(true, undefined, true);
  // Fire's VM requires an explicit choice even when the engine already has the lane.
  // Reselecting the same id keeps the engine's current turn and subscriptions.
  const select = vm.selectOrcaChat;
  useEffect(() => {
    let mounted = true;
    void chatAtOpen(new URL(window.location.href), profiles).then(selected => {
      if (mounted && selected) void select(selected);
    }).catch((error: Error) => { if (mounted) setRouteError(error.message); });
    return () => { mounted = false; };
  }, [select, profiles]);
  const readDraft = useRef(vm.readSelectedDraft);
  readDraft.current = vm.readSelectedDraft;
  useEffect(() => {
    const goto = (event: Event) => {
      const detail: string | HudTarget = (event as CustomEvent).detail;
      const target = typeof detail === 'string' ? {chat: detail, profile: null} : detail;
      if (!target) return;
      if (target.profile && target.profile !== hudTarget(new URL(location.href)).profile) {
        flush();
        window.location.replace(hudTargetUrl(location.href, target));
      } else if (target.chat) void select(target.chat);
    };
    const flush = () => {
      const current = readDraft.current();
      if (vm.selectedOrcaChatId && !current.pendingSubmission && (current.value || current.attachments.length)) {
        writeDraft(vm.selectedOrcaChatId, current.value, current.attachments);
      }
    };
    window.addEventListener('fire:hud-goto', goto);
    window.addEventListener('fire:hud-flush', flush);
    return () => {
      window.removeEventListener('fire:hud-goto', goto);
      window.removeEventListener('fire:hud-flush', flush);
    };
  }, [select, vm.selectedOrcaChatId]);
  useEffect(() => { hudMessage('hud.ready'); }, []);
  const root = useRef<HTMLDivElement>(null);
  const [controls, setControls] = useState<HTMLElement | null>(null);
  const [voiceMenu, setVoiceMenu] = useState<HTMLElement | null>(null);
  const [voicePicker, setVoicePicker] = useState<HTMLButtonElement | null>(null);
  const voiceTrigger = useRef<HTMLButtonElement>(null);
  const [typing, setTyping] = useState(false);
  const [recent, setRecent] = useState(false);
  const [grace, setGrace] = useState(false);
  const [activity] = useState(() => recentActivity(setRecent, editorFocused));
  const native = !!shell()?.capabilities.includes('hud.bounds');
  // The HUD's own key (Hide HUD) runs its command (the window as data), through this page's keys.
  useKeyCommands('hud');
  useCommand('hud.hide', 'Hide this floating HUD (Hide HUD).', {}, [], () => {
    if (!native) return fail('shell_unavailable', 'needs the Fire app');
    hudMessage('hud.hide');
    return ok({ said: 'The HUD is hidden.' });
  });
  const game = useFullscreenApp();
  const edge = useHudEdge();
  const [filled, setFilled] = useState(false);
  useHudMaterial(root, filled);
  const drag = useHudComposerDrag(native);
  const resize = useHudResizeHandle();
  useHudClickThrough(root);

  const items = vm.selectedOrcaItems;
  const last = items.at(-1);
  const signature = [vm.selectedOrcaChatId, items.length, last?.itemId, last?.text?.length].join(':');
  useEffect(() => { activity.bump(); }, [activity, signature]);
  // The HUD stays while it hears the user, while the agent works and while the reply is spoken; it fades HOLD
  // after the last of them (timing.ts).
  const live = hudLive(vm);
  const speaking = !!vm.audioInterruptEndpoint;
  useEffect(() => {
    // A send can take the caret away without a blur (the editor is disabled while the message goes): ask again.
    setTyping(editorFocused());
    if (live) {
      setGrace(true);
      activity.bump();
    } else {
      const timer = setTimeout(() => setGrace(false), HOLD);
      return () => clearTimeout(timer);
    }
  }, [activity, live]);
  useEffect(() => {
    const loadKeys = () => { if (native) void loadShortcutState().catch(() => {}); };
    const focus = () => { setTyping(editorFocused()); loadKeys(); };
    loadKeys();
    const blur = () => { setTyping(false); activity.bump(true); };
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    return () => {
      activity.close();
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
    };
  }, [activity, native]);

  useLayoutEffect(() => {
    const element = root.current!;
    const bar = element.querySelector<HTMLElement>('.hud-bar')!;
    setControls(bar.querySelector<HTMLElement>('.se-composer-control-row'));
    const voice = bar.querySelector<HTMLElement>('[data-widget="voice-controls"]');
    setVoiceMenu(voice);
    const findPicker = () => setVoicePicker(bar.querySelector<HTMLButtonElement>('.fm-voice-chip'));
    findPicker();
    const pickerObserver = new MutationObserver(findPicker);
    pickerObserver.observe(bar, {childList: true, subtree: true});
    const trigger = voiceTrigger.current;
    if (voice && trigger) {
      voice.id = 'hud-voice-controls';
      voice.setAttribute('popover', 'auto');
      trigger.popoverTargetElement = voice;
    }
    const composer = bar.querySelector<HTMLElement>('.se-text-composer-widget') ?? bar;
    const content = element.querySelector<HTMLElement>('.compact-transcript-content');
    function measure() {
      const width = composer.getBoundingClientRect().width;
      const editor = bar.querySelector('textarea');
      element.toggleAttribute('data-compact', width < 560);
      const expanded = !!editor?.value && (element.hasAttribute('data-stacked') || editor.value.trimEnd().includes('\n') || editor.scrollHeight > 36);
      element.toggleAttribute('data-stacked', width < 320 || expanded);
      element.toggleAttribute('data-minimal', width < 180);
      const rows = content?.querySelectorAll<HTMLElement>('[data-rail-item], .compact-transcript-content > .mb-6, .fm-approval-card, .fm-queue-card');
      const span = rows?.length ? rows[rows.length - 1].getBoundingClientRect().bottom - rows[0].getBoundingClientRect().top : 0;
      const barHeight = bar.getBoundingClientRect().height;
      const height = hudTranscriptHeight({ barHeight, contentHeight: span >= 1 ? span + 12 : 0, viewportHeight: window.innerHeight });
      setFilled(barHeight + height >= window.innerHeight - 1);
      element.style.setProperty('--hud-bar-height', Math.round(barHeight) + 'px');
      element.style.setProperty('--hud-band-height', height + 'px');
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(composer);
    bar.addEventListener('input', measure);
    if (content) observer.observe(content);
    window.addEventListener('resize', measure);
    return () => { pickerObserver.disconnect(); bar.removeEventListener('input', measure); observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [vm.selectedView != null, signature, vm.pendingConsent]);

  const draftEmpty = useSelectedDraft(vm, (draft) => !draft.value.trim() && !draft.attachments.length);
  const voicePrimary = vm.selectedSupportsVoice && !vm.sending && draftEmpty;
  const awaitingInput = !!vm.pendingConsent || vm.selectedOrcaChat?.state === 'waiting' || vm.selectedOrcaChat?.state === 'blocked';
  const held = game || live || grace || awaitingInput;
  return <div ref={root} onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (vm.stopTarget && !awaitingInput && editorFocused() && !document.querySelector(':popover-open,[role=dialog],[role=menu],[role=listbox]')) {
      event.preventDefault();
      void vm.stopSelectedTurn();
    }
  }} className="fm-main" data-hud-shell="" data-hud-edge={edge} data-hud-game={game ? '' : undefined} data-chat={vm.selectedOrcaChatId} data-busy={vm.sending || undefined}
    data-hud-speaking={speaking || undefined}
    data-hud-typing={typing ? '' : undefined} data-hud-held={held ? '' : undefined}
    data-hud-recent={recent || held ? '' : undefined}
    onFocus={() => setTyping(editorFocused())}
    onBlur={() => { setTyping(false); activity.bump(true); }}
    style={Object.fromEntries(Object.entries(motion).map(([k, ms]) => ['--hud-' + k, ms + 'ms'])) as CSSProperties}>
    <div className="hud-sheet" aria-hidden="true" />
    <div className="hud-bar" data-native={native || undefined} data-hud-grabbing={drag.grabbing ? '' : undefined} onPointerDownCapture={event => {
      if (!(event.target instanceof Element && event.target.closest(':popover-open'))) drag.onPointerDown(event);
    }}>
      {native && <div className="hud-window-buttons">
        <button type="button" aria-label="Reset HUD layout" title="Reset HUD layout" onClick={() => hudMessage('hud.reset')}><ArrowCounterClockwise /></button>
        <button type="button" aria-label="Exit HUD" title="Exit HUD" onClick={() => hudMessage('hud.hide')}><ArrowsIn /></button>
      </div>}
      <div className="hud-chat-row">
        <ChatPicker current={vm.selectedOrcaChatId} title={vm.selectedOrcaChat?.title?.trim() || 'Pick a chat'} onPick={chat => {
          void select(chat);
          root.current?.querySelector('textarea')?.focus();
        }} />
      </div>
      {vm.selectedView && <button ref={voiceTrigger} className="hud-mic-menu" aria-label="Voice controls"
        aria-controls="hud-voice-controls" type="button"><Microphone aria-hidden="true" /></button>}
      {voiceMenu && voicePicker && createPortal(
        <button className="hud-voice-picker" type="button" onClick={() => {
          voiceMenu.hidePopover();
          voicePicker.click();
        }}>Voice and language</button>, voiceMenu)}
      {controls && voicePrimary && createPortal(
        <button className="hud-voice-primary" type="button" aria-label={vm.isListening ? 'End voice conversation' : 'Start voice conversation'}
          onClick={() => vm.isListening ? vm.stopListening() : void vm.startListening()}><Waveform aria-hidden="true" /></button>, controls)}
      {vm.selectedView ? <ActiveFoot vm={{...vm,
        sendMessage: hudSubmit(vm.sendMessage, vm.selectedOrcaChatId, admission),
        steerMessage: hudSubmit(vm.steerMessage, vm.selectedOrcaChatId, admission)}} live /> : <p>{routeError || 'Select a chat.'}</p>}
    </div>
    <div className="hud-band" onPointerDown={e => {
      if (e.button === 0 && e.target instanceof Element && !e.target.closest('a,button,input,textarea,select,[contenteditable],[role=button],[role=link]')) {
        e.preventDefault();
        root.current?.querySelector('textarea')?.focus();
      }
    }}>
      {vm.selectedView && <LivePane vm={vm} agent={vm.selectedView} />}
    </div>
    <PaneFileDrop sessionId={vm.selectedOrcaChatId} focused onSettled={vm.addDraftAttachment} />
    {native && HUD_RESIZE_DIRECTIONS.map(direction => <div key={direction} aria-hidden="true"
      data-hud-resize={direction} data-hud-grabbing={resize.resizing ? '' : undefined}
      onPointerDown={event => resize.onPointerDown(event, direction)} />)}
  </div>;
}
