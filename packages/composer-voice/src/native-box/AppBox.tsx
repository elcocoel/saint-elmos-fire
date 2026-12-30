// fire host file: today's message box, worked by Fire for iPhone's own (app-box.ts has the seam and who says what).
//
// The page's composer stays mounted and stays the owner: its draft, its chat, its dictation, its sending. While the
// app's box stands in for it, the dock is kept out of sight in the same place (app-box.css) and this works it as a
// finger would: letters go through the field's own input event, buttons are pressed. What the page writes itself
// (dictated words, a restored draft, a slash command, the box emptied by Send) goes to the app as a change.
'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { sessionScopeKey } from '@/lib/sessions/session-scope';
import { orcaChatEndpoint } from '@/viewmodels/useSwitchBoardVM';
import { attachFiles, fileIntake } from '../ComposerAttachments';
import type { FloorViewModel } from '../ChatFloor';
import { onTentative, tentativeOf } from '../composer-tail';
import { readSavedDraft, writeDraft } from '../draft-keeper';
import { useSelectedDraft } from '../draft-store';
import { withVoiceHome } from '../voice-home';
import { keysAtHand } from '@elmo/ui/client-platform';
import { frameLatest } from '@elmo/ui/frame-latest';
import { watchPlace } from '@elmo/ui/watch-place';
import { heardOf } from '@elmo/transcript/orca-transcript';
import { PERMISSION_CHOSEN } from '@elmo/transcript/orca/components/native-chat/ChatSettingsPicker';
import { setBoxKeeper, takeFront, toApp, useBoxNow, type AppWord, type Caret } from './app-box';
import { useAppKeys } from './app-keys';
import { ASIDE, LOOK, modeButton, readDock } from './dock-state';
import { caretThrough, changeBetween } from './text-change';
import { readWave } from './wave';
import { WordsLink } from './words-link';
import './app-box.css';

const FIELD = '.se-composer-textarea';
const DOCK = '[data-widget="control-dock"]';
/** Where the chat ends and what stands between it and the app's box begins (AppGround). */
const GROUND = ':scope > .fm-app-ground';
/** The page's dock is never lower than its own top line, also when nothing in it stands there. */
const LINE = 1; // ui-gate-ok: a measured height in CSS pixels, not a drawn size
/** The rows that scroll sideways when the window can't hold every group or pane (window-group-frame.css). */
const ROWS = '.fm-window-groups, .fm-panes';
const NEAR = 32; // ui-gate-ok: where to look, in CSS pixels over the box
/** How near its foot a chat counts as showing its newest words (follow-the-foot.ts FOOT_THRESHOLD_PX). */
const FOOT = 64; // ui-gate-ok: a scroll distance in CSS pixels, not a drawn size
/** The hold the app's orb makes, told apart from a finger's on the page. */
const HOLD = 7001;
/** "I have all of yours" waits this long for a change to carry it. */
const SEEN_MS = 250; // ui-gate-ok: a wait, not a drawn duration
/** How often a covered box looks whether it is free. */
const COVERED_MS = 1000; // ui-gate-ok: a wait, not a drawn duration
/** Another layout is still for this long after: as long as `around` looks. */
const SETTLE_MS = 600; // ui-gate-ok: a wait, not a drawn duration
/** A kept draft with files comes back once the engine has answered for them (draft-keeper.ts). */
const RESTORE_MS = 1500; // ui-gate-ok: a wait, not a drawn duration

interface Doc { id: number; chat: string; scope: string; link: WordsLink }
let nextDoc = 1;
/** Chats left with letters still on their way from the app, newest last. */
const left: Doc[] = [];

const write = (drafts: FloorViewModel['drafts'], at: Doc, text: string) =>
  drafts.update((all) => ({ ...all, [at.scope]: { ...drafts.selected(at.scope), value: text } }));

/** Letters typed for a chat that has since been left: they are that chat's. */
function hearLate(drafts: FloorViewModel['drafts'], word: Extract<AppWord, { word: 'words' }>): void {
  const at = left.find((one) => one.id === word.doc);
  if (!at) return;
  const { value } = drafts.selected(at.scope);
  if (value !== at.link.text) at.link.made(changeBetween(at.link.text, value));
  if (!at.link.heard(word)) return;
  write(drafts, at, at.link.text);
  writeDraft(at.chat, at.link.text, drafts.selected(at.scope).attachments);
}

/** Writes the field as typing does: the composer's own onChange hears it. */
function typeInto(field: HTMLTextAreaElement, value: string, [start, end]: Caret): void {
  const same = field.value === value;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, value);
  field.setSelectionRange(start, end);
  // The same words with the caret elsewhere: React passes on an input only when the value it remembers is another.
  if (same) (field as { _valueTracker?: { setValue(value: string): void } })._valueTracker?.setValue(`${value}\0`);
  flushSync(() => { field.dispatchEvent(new Event('input', { bubbles: true })); });
}

/** The theme's own colours, for the app to draw with. */
function readLook(probe: HTMLElement): Record<string, string> {
  const look: Record<string, string> = {};
  for (const name of LOOK) {
    probe.style.color = `var(--${name})`;
    look[name] = getComputedStyle(probe).color;
  }
  return look;
}

/** Runs `look` for every change of the dock, once a frame. */
function watchDock(dock: Element, look: () => void): () => void {
  let frame = 0;
  const soon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; look(); }); };
  const observer = new MutationObserver(soon);
  observer.observe(dock, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['disabled', 'aria-label', 'aria-pressed', 'data-state', 'data-mode', 'data-transcribing', 'data-choices', 'data-critical'] });
  return () => { observer.disconnect(); cancelAnimationFrame(frame); };
}

export function AppBox({ vm }: { vm: FloorViewModel }) {
  const box = useBoxNow(), here = useRef<HTMLSpanElement>(null);
  const on = box.offered && box.chosen && !!vm.selectedOrcaChatId, room = useRoom(here, on);
  if (!on) return null;
  // Measured in the phone's layout too: when the layout changes under it, the box is there without a break.
  return <>
    <span ref={here} hidden />
    {room || !box.pad ? <Front vm={vm} height={box.height} under={box.under} pad={box.pad} /> : null}
  </>;
}

/** The narrowest iPhone's width. In a narrower pane the app's controls don't fit, and today's box stays. */
const LEAST = 320; // ui-gate-ok: a pane's width in CSS pixels, not a drawn size
function useRoom(here: { current: HTMLElement | null }, on: boolean): boolean {
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    const pane = here.current?.closest<HTMLElement>('[data-tab-group-id]');
    if (!on || !pane) return;
    setRoom(pane.offsetWidth >= LEAST);
    const size = new ResizeObserver(([entry]) => { if (entry) setRoom(entry.contentRect.width >= LEAST); });
    size.observe(pane);
    return () => size.disconnect();
  }, [on]);
  return room;
}

function Front({ vm, height, under, pad }: { vm: FloorViewModel; height: number | null; under: boolean; pad: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const notify = useChatLifecycle()?.notify;
  const chat = vm.selectedOrcaChatId!;
  const value = useSelectedDraft(vm, (draft) => draft.value);
  const files = useSelectedDraft(vm, (draft) => draft.attachments.length > 0);
  const voiceHere = withVoiceHome(vm);
  const shown = height !== null;
  const latest = useRef({ vm, notify, files, pad, quiet: false, preview: null as string | null });
  latest.current = { vm, notify, files, pad, quiet: !!vm.audioInterruptEndpoint, preview: voiceHere.dictationPreview };
  const doc = useRef<Doc | null>(null);
  /** The dictated sentence's words are the composer's to rewrite: a caret moved meanwhile waits here for its end, and
   *  goes with the words until then. */
  const dictated = useRef(false);
  const held = useRef<Caret | null>(null);
  const said = useRef('');
  /** The hold was taken back: the words heard in it leave the chat, one still on its way too, until the next hold. */
  const takenBack = useRef(false);
  const forgetTakenBack = () => {
    if (!takenBack.current) return;
    const { vm: now } = latest.current, at = now.selectedOrcaChatId!;
    const heard = now.heardRowsFor(at).filter((row) => heardOf(row)?.state === 'listening').map((row) => row.id);
    if (heard.length) now.forgetHeard(at, heard);
  };
  useEffect(forgetTakenBack, [vm.heardRowsFor]);

  const work = useRef(null as unknown as ReturnType<typeof makeWork>);
  function makeWork() {
    const dock = () => slot.current?.parentElement?.querySelector(DOCK) ?? null;
    const field = () => dock()?.querySelector<HTMLTextAreaElement>(FIELD) ?? null;
    const press = (selector: string) => dock()?.querySelector<HTMLButtonElement>(selector)?.click();
    let seenSoon: ReturnType<typeof setTimeout> | undefined;
    const caret = (): Caret => {
      const node = field(), length = doc.current?.link.text.length ?? 0;
      return node && node.value === doc.current?.link.text ? [node.selectionStart, node.selectionEnd] : [length, length];
    };
    /** The end of the dictated words that may still change, for the app to draw lighter. */
    const tail = (): Caret | null => {
      const node = field(), at = node && node.value === doc.current?.link.text ? tentativeOf(node) : null;
      return at && [at.start, at.end];
    };
    let toldTail = '';
    /** Words for the app, or only "I have all of yours", and always their light end. */
    const say = (at: Doc, news: object) => {
      const light = tail();
      toldTail = JSON.stringify(light);
      toApp({ word: 'words', doc: at.id, ...news, tail: light });
    };
    /** The pause may settle the words as they were. */
    const tellTail = () => {
      const at = doc.current;
      if (!at || words(at) !== at.link.text || JSON.stringify(tail()) === toldTail) return;
      say(at, at.link.seen);
    };
    const open = () => {
      const { drafts, draftScope } = latest.current.vm;
      if (doc.current) left.push(doc.current);
      if (left.length > 8) left.shift();
      doc.current = { id: nextDoc++, chat: latest.current.vm.selectedOrcaChatId!, scope: draftScope, link: new WordsLink(drafts.selected(draftScope).value, true) };
      dictated.current = false;
      held.current = null;
      const light = tail();
      toldTail = JSON.stringify(light);
      const { text } = doc.current.link;
      // On an iPad the keyboard came along: a draft that waited goes on at its end, not before its first letter.
      if (latest.current.pad && caret()[1] === 0) field()?.setSelectionRange(text.length, text.length);
      toApp({ word: 'open', doc: doc.current.id, chat: doc.current.chat, text, caret: caret(), tail: light });
    };
    /** What the page wrote itself goes to the app. */
    const tell = (at: Doc, now: string) => {
      if (now === at.link.text) return;
      const there: Caret = field()?.value === now ? [field()!.selectionStart, field()!.selectionEnd] : [now.length, now.length];
      dictated.current = !!latest.current.preview;
      clearTimeout(seenSoon);
      const change = changeBetween(at.link.text, now, there[1]);
      held.current &&= caretThrough(held.current, change);
      say(at, { ...at.link.made(change), caret: held.current ?? there });
    };
    /** The caret the user left somewhere while the sentence was written. */
    const putHeld = () => {
      const place = held.current, node = field();
      held.current = null;
      if (!place || !node || node.value !== doc.current?.link.text) return;
      if (place[0] !== node.selectionStart || place[1] !== node.selectionEnd) typeInto(node, node.value, place);
    };
    const words = (at: Doc) => latest.current.vm.drafts.selected(at.scope).value;
    const hearWords = (word: Extract<AppWord, { word: 'words' }>) => {
      const at = doc.current;
      if (at?.id !== word.doc) { hearLate(latest.current.vm.drafts, word); return; }
      try {
        flushSync(() => {}); // what the page has under way is in the draft, and told, before the app's letters go in
        tell(at, words(at));
        const change = at.link.heard(word);
        if (change) {
          const place = word.caret.map((one) => at.link.placed(one, word.seen)) as Caret;
          const node = field();
          dictated.current = false;
          held.current = null;
          if (node) typeInto(node, at.link.text, place);
          if (words(at) !== at.link.text) write(latest.current.vm.drafts, at, at.link.text);
        }
        clearTimeout(seenSoon);
        seenSoon = setTimeout(() => { if (at === doc.current) say(at, at.link.seen); }, SEEN_MS);
      } catch {
        open(); // the two ends no longer agree: begin again from the page's draft
      }
    };
    const hear = (word: AppWord) => {
      const at = doc.current;
      switch (word.word) {
        case 'words': hearWords(word); break;
        case 'caret': {
          const node = field();
          if (!at || word.doc !== at.id || !node) break;
          flushSync(() => {});
          tell(at, words(at));
          if (node.value !== at.link.text) break;
          const place = word.caret.map((one) => at.link.placed(one, word.seen)) as Caret;
          held.current = place;
          if (!dictated.current) putHeld();
          break;
        }
        case 'send':
          if (word.doc !== at?.id) break;
          flushSync(() => {});
          press('.se-composer-send');
          say(at, at.link.seen);
          break;
        case 'return': {
          const node = field();
          if (word.doc !== at?.id || !node) break;
          flushSync(() => {});
          const key = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: !!word.shift, bubbles: true, cancelable: true });
          if (node.dispatchEvent(key)) {
            const start = node.selectionStart;
            typeInto(node, `${node.value.slice(0, start)}\n${node.value.slice(node.selectionEnd)}`, [start + 1, start + 1]);
          }
          break;
        }
        case 'key': { // a real keyboard's, for Fire itself: pressed where the user types, as if this field had it
          const node = field();
          if (!node) break;
          flushSync(() => {});
          const { code, key } = word;
          for (const name of ['keydown', 'keyup']) node.dispatchEvent(new KeyboardEvent(name, { key, code,
            metaKey: word.meta, ctrlKey: word.ctrl, altKey: word.alt, shiftKey: word.shift, bubbles: true, cancelable: true }));
          break;
        }
        case 'paste': {
          const node = field();
          if (word.doc !== at?.id || !node) break;
          const data = new DataTransfer();
          data.setData('text/plain', word.text);
          const paste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
          if (node.dispatchEvent(paste)) {
            const start = node.selectionStart, end = start + word.text.length;
            typeInto(node, node.value.slice(0, start) + word.text + node.value.slice(node.selectionEnd), [end, end]);
          }
          break;
        }
        case 'orb': {
          const orb = dock()?.querySelector<HTMLButtonElement>('.se-voice-orb');
          // In dictation a second tap finishes: the last words are kept and the microphone goes off. Today's orb mutes there.
          if (orb?.dataset.mode === 'dictation' && orb.dataset.state === 'listening') latest.current.vm.toggleComposerDictation();
          else orb?.click();
          break;
        }
        case 'hold': {
          const orb = dock()?.querySelector('.se-voice-orb');
          const name = { down: 'pointerdown', up: 'pointerup', cancel: 'pointercancel' }[word.now];
          orb?.dispatchEvent(new PointerEvent(name, { pointerId: HOLD, isPrimary: true, pointerType: 'touch', bubbles: true, cancelable: true }));
          takenBack.current = word.now === 'cancel';
          forgetTakenBack();
          holdsPanes(word.now === 'down');
          break;
        }
        case 'mode': { const node = dock(); if (node) modeButton(node, word.mode)?.click(); break; }
        case 'permission': dock()?.querySelector('.fm-permission-trigger')?.dispatchEvent(new CustomEvent(PERMISSION_CHOSEN, { detail: word.id ?? null })); break;
        case 'press':
          if (word.what === 'quiet') latest.current.vm.interruptFloor();
          else press({ stop: '.se-composer-turn-stop', model: '.fm-model-trigger', voice: '.fm-voice-chip', ...ASIDE }[word.what]);
          break;
        case 'again': open(); break; // the app's end no longer agrees
        case 'touch': // a finger on the app's box is a finger outside the page's lists
          for (const name of ['pointerdown', 'mousedown']) slot.current?.dispatchEvent(new MouseEvent(name, { bubbles: true }));
          break;
        default:
      }
    };
    const letGo = () => {
      const at = doc.current;
      if (!at || !held.current || dictated.current) return;
      flushSync(() => {});
      tell(at, words(at));
      putHeld();
    };
    return { open, hear, tellTail, letGo, tell: () => { if (doc.current) tell(doc.current, words(doc.current)); }, stop: () => clearTimeout(seenSoon) };
  }
  work.current ??= makeWork();

  // This pane's box is in front for as long as it is this chat's. A draft with files waits for the engine's word on them.
  useEffect(() => {
    let out: (() => void) | undefined;
    const take = () => { out ??= takeFront({ open: work.current.open, hear: (word) => work.current.hear(word) }); };
    const { drafts, draftScope } = latest.current.vm;
    const empty = () => { const draft = drafts.selected(draftScope); return !draft.value && !draft.attachments.length && !draft.pendingSubmission; };
    if (!empty() || !readSavedDraft(chat)?.attachments.length) take();
    const unsubscribe = out ? undefined : drafts.subscribe(() => { if (!empty()) take(); });
    const late = out ? undefined : setTimeout(take, RESTORE_MS);
    return () => {
      unsubscribe?.();
      clearTimeout(late);
      out?.();
      work.current.stop();
      if (doc.current) left.push(doc.current);
      doc.current = null;
    };
  }, [chat, vm.draftScope]);

  // After the composer's own layout effects (it is mounted before this): the field and its caret are what they will be.
  useLayoutEffect(() => { work.current.tell(); }, [value]);
  // A sentence ended, and the composer has taken its last words: the box is the user's again, and so is the caret.
  useEffect(() => {
    if (voiceHere.dictationPreview) return;
    dictated.current = false;
    queueMicrotask(() => work.current.letGo()); // the composer writes its last words in this same turn: they go first
  }, [voiceHere.dictationPreview]);

  // It outlives this pane: letters and files on their way when a chat is left still reach it.
  useEffect(() => {
    const { drafts } = vm;
    setBoxKeeper({
      attach: (to, file) => attachFiles(to, [fileIntake(file)], latest.current.vm.addDraftAttachment, latest.current.notify ?? (() => {})),
      keep: (to, text, sent) => {
        const scope = sessionScopeKey(orcaChatEndpoint(to), to);
        const draft = drafts.selected(scope);
        const saved = readSavedDraft(to);
        if (draft.pendingSubmission || draft.value || (sent && !saved?.value)) return;
        writeDraft(to, text, saved?.attachments);
      },
      late: (word) => hearLate(drafts, word),
    });
  }, [vm.drafts]);

  // What the dock shows, for the app to show.
  const dock = useDock(slot);
  useEffect(() => {
    if (!dock) return;
    const look = () => {
      const now = JSON.stringify(readDock(dock, latest.current));
      if (now === said.current) return;
      said.current = now;
      toApp({ word: 'state', ...JSON.parse(now) });
    };
    said.current = '';
    look();
    return watchDock(dock, look);
  }, [dock, chat, shown, files, !!vm.audioInterruptEndpoint, !!vm.selectedView]);

  // The light end of the dictated words, also when it alone changes. After the composer has put the caret there too.
  useEffect(() => {
    const field = dock?.querySelector<HTMLTextAreaElement>(FIELD);
    return field ? onTentative(field, () => queueMicrotask(() => work.current.tellTail())) : undefined;
  }, [dock]);

  // The voice, as Fire's own wave draws it: only while there is one, and once a frame, as that one is drawn.
  const { voiceSignal, isListening } = voiceHere;
  useEffect(() => {
    if (!shown || !isListening || !dock) return;
    let told = '';
    const tellFrame = frameLatest<null>(() => {
      const now = readWave(dock, voiceSignal.getSnapshot().trail), next = JSON.stringify(now);
      if (next !== told) { told = next; toApp({ word: 'level', ...now }); }
      if (now.long !== 1) tellFrame.push(null); // the line is on its way to the centre, or back, between two samples too
    });
    const out = voiceSignal.subscribe(() => tellFrame.push(null));
    return () => { out(); tellFrame.cancel(); toApp({ word: 'level', wave: [], part: 0 }); };
  }, [shown, isListening, voiceSignal, dock]);

  const realKeyboard = useRealKeyboard();
  usePlace(slot, shown, pad);
  useAppKeys(dock, shown && (pad || realKeyboard));
  useEffect(() => () => holdsPanes(false), []);
  useStands(slot, shown, under);
  useFoot(shown && pad);
  return <div ref={slot} className="fm-app-box" data-under={shown && under ? '' : undefined} aria-hidden="true" style={shown ? { height } : undefined} hidden={!shown} />;
}

/** An iPad's real keyboard, also in a window as narrow as a phone. An iPhone's app never says there is one. */
function useRealKeyboard(): boolean {
  return useSyncExternalStore((changed) => {
    window.addEventListener('fire:real-keyboard', changed);
    return () => window.removeEventListener('fire:real-keyboard', changed);
  }, keysAtHand, () => false);
}

const FINGER = ['pointerdown', 'pointerup', 'mousedown', 'click'] as const;
/** In the middle of a hold the box stays under the finger that holds it: another finger moves it to no other pane. */
function elsewhere(event: Event): void {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const group = event.target.closest('[data-tab-group-id]');
  if (group && group.hasAttribute('data-focused') && event.target.closest('[data-tab-group-body-id]')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}
function holdsPanes(on: boolean): void {
  for (const name of FINGER) {
    if (on) window.addEventListener(name, elsewhere, true);
    else window.removeEventListener(name, elsewhere, true);
  }
}

/**
 * The page's dock beside this slot. Another takes its place when the chat's live journal arrives, a moment after the page
 * is there (ChatFloor.tsx, ActiveFoot): one that watched the first dock would show a microphone that never goes on.
 */
function useDock(slot: { current: HTMLDivElement | null }): HTMLElement | null {
  const [dock, setDock] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const column = slot.current?.parentElement;
    if (!column) return;
    const find = () => setDock(column.querySelector<HTMLElement>(DOCK));
    find();
    const tree = new MutationObserver(find);
    tree.observe(column, { childList: true });
    return () => tree.disconnect();
  }, []);
  return dock;
}

/**
 * First of all that stands between the chat and the app's box, and the ground under it: what comes after it, up to the box,
 * lies over the chat (app-box.css).
 */
export function AppGround() {
  return useBoxNow().height === null ? null : <div className="fm-app-ground" aria-hidden="true" />;
}

/**
 * What stands between the chat and the app's box gets the ground it lies on. With a box of glass (`under`) the chat runs on
 * under both: its view reaches down to the box's foot, with as much room at its end, so the newest words still rest above
 * all of it and every distance to the chat's foot stays what it was.
 */
function useStands(slot: { current: HTMLDivElement | null }, shown: boolean, under: boolean): void {
  useLayoutEffect(() => {
    const box = slot.current, column = box?.parentElement;
    if (!shown || !box || !column) return;
    let host: HTMLElement | null = null, words: HTMLElement | null = null, told = -1, high = -1;
    const clear = () => {
      for (const name of ['margin-bottom', 'flex']) host?.style.removeProperty(name);
      for (const name of ['padding-bottom', 'scroll-padding-bottom']) words?.style.removeProperty(name);
    };
    const lay = () => {
      const ground = column.querySelector<HTMLElement>(GROUND);
      if (!ground) return;
      let stands = false;
      for (let at = ground.nextElementSibling; at && at !== box; at = at.nextElementSibling) stands ||= (at as HTMLElement).offsetHeight > LINE;
      ground.toggleAttribute('data-stands', stands);
      const top = ground.offsetTop, room = box.offsetTop - top;
      if (room !== high) { high = room; ground.style.setProperty('--fm-app-stands', `${room}px`); }
      const low = room + box.offsetHeight;
      if (!under || !host || !words || low === told) return;
      // A chat at its newest words stays at them while the box grows; one scrolled up keeps its place.
      const grown = told < 0 ? 0 : low - told;
      const fromFoot = words.scrollHeight - words.scrollTop - words.clientHeight - Math.max(0, grown);
      told = low;
      // What it reaches down it takes from nobody: where the room is short, a card gives way as it does without a box of glass.
      host.style.marginBottom = `${-low}px`;
      host.style.flex = `1 0 ${low}px`;
      words.style.paddingBottom = words.style.scrollPaddingBottom = `${low}px`;
      if (grown && fromFoot <= FOOT) words.scrollTop = words.scrollHeight - words.clientHeight - Math.max(0, fromFoot);
    };
    const size = new ResizeObserver(lay);
    const find = () => {
      const next = column.querySelector<HTMLElement>(':scope > .fm-rail-host');
      const view = next?.querySelector<HTMLElement>(':scope > .fm-transcript-viewport') ?? null;
      size.disconnect();
      for (const one of column.children) if (one !== next) size.observe(one);
      if (next !== host || view !== words) {
        clear();
        [host, words, told] = [next, view, -1];
        if (host) tree.observe(host, { childList: true });
      }
      lay();
    };
    const tree = new MutationObserver(find);
    tree.observe(column, { childList: true });
    find();
    return () => { size.disconnect(); tree.disconnect(); clear(); };
  }, [shown, under]);
}

/**
 * On an iPad the page is made lower and higher for the keyboard. The chats that show their newest words, in every pane,
 * go on showing them; one scrolled up keeps its place. (On an iPhone typing-motion.ts does it, in the keyboard's movement.)
 */
function useFoot(on: boolean): void {
  useLayoutEffect(() => {
    if (!on) return;
    const high = new Map<Element, { width: number; height: number }>();
    const size = new ResizeObserver((entries) => {
      for (const { target, borderBoxSize: [box] } of entries) {
        const width = box?.inlineSize ?? 0, height = box?.blockSize ?? 0, was = high.get(target), view = target as HTMLElement;
        high.set(target, { width, height });
        if (!was || was.width !== width || was.height <= height) continue;
        const most = view.scrollHeight - view.clientHeight, fromFoot = most - (was.height - height) - view.scrollTop;
        if (fromFoot <= FOOT) view.scrollTop = most - Math.max(0, fromFoot);
      }
    });
    const find = () => {
      const now = new Set(document.querySelectorAll('.fm-transcript-viewport'));
      for (const view of high.keys()) if (!now.has(view)) { size.unobserve(view); high.delete(view); }
      for (const view of now) if (!high.has(view)) { high.set(view, { width: 0, height: 0 }); size.observe(view, { box: 'border-box' }); }
    };
    find();
    // As the app's field takes the keyboard, before the page is made lower: every pane's chat is there by then.
    const word = (event: Event) => { if ((event as CustomEvent<AppWord>).detail?.word === 'typing') find(); };
    window.addEventListener('fire:box', word);
    return () => { window.removeEventListener('fire:box', word); size.disconnect(); };
  }, [on]);
}

/**
 * Where the app's box stands, the colours it takes, and whether something of the page lies over its place. On an iPad
 * (`pad`) that is a pane's place, told again for every pane, also while the keyboard is up.
 */
function usePlace(slot: { current: HTMLDivElement | null }, shown: boolean, pad: boolean): void {
  const stood = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const node = slot.current;
    if (!shown || !node) { stood.current = null; return; }
    // The layout changed under the box (a folding phone opened): the list and the panes are on their way to their places,
    // and what lies over it for that moment covers nothing. Covered, it would lose the keyboard.
    const settled = stood.current !== null && stood.current !== pad ? performance.now() + SETTLE_MS : 0;
    stood.current = pad;
    const root = document.documentElement;
    const probe = document.createElement('span');
    probe.hidden = true;
    node.append(probe);
    const shell = node.closest<HTMLElement>('.fm-shell');
    const ground = node.parentElement?.querySelector(GROUND);
    let foot = -1, at = '', strip = 0, look = '', covered = '', frame = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const place = () => {
      // While typing the box stands on the keyboard, which the app sees itself. Measured as laid out: the keyboard's
      // movement only draws the box elsewhere.
      const typing = root.hasAttribute('data-keyboard');
      if (shell && (pad || !typing)) {
        let bottom = node.offsetHeight;
        for (let at: HTMLElement | null = node; at && at !== shell; at = at.offsetParent as HTMLElement | null) bottom += at.offsetTop;
        const next = Math.round(shell.offsetHeight - bottom);
        if (pad) {
          // The usage line steps away for the keyboard (shell.css): the app knows the box's place in both, before it moves.
          strip = shell.querySelector<HTMLElement>('.fm-usage-strip')?.offsetHeight || strip;
          const { left, width } = node.getBoundingClientRect(), words = parseFloat(getComputedStyle(probe).maxWidth);
          const now = { foot: typing ? next + strip : next, typing: typing ? next : Math.max(0, next - strip), left, width, words: Number.isFinite(words) ? words : width };
          const told = JSON.stringify(now);
          if (told !== at) { at = told; toApp({ word: 'place', ...now }); }
        } else if (next !== foot) { foot = next; toApp({ word: 'place', foot }); }
      }
      const mode = root.getAttribute('data-constellation-mode');
      const colours = { ...readLook(probe), dark: mode === 'dark' || (mode !== 'light' && scheme.matches) };
      const told = JSON.stringify(colours);
      if (told !== look) { look = told; toApp({ word: 'look', ...colours }); }
    };
    const cover = () => {
      const { left: x, top, width, height } = node.getBoundingClientRect();
      const lies = (y: number, ...parts: number[]) => parts.some((part) => {
        const at = x + width * part;
        if (at < 0 || at >= window.innerWidth) return true; // its pane was scrolled partly out of the window
        const top_ = document.elementFromPoint(at, y);
        return !!top_ && top_ !== node && !top_.closest('[data-tab-group-body-id]');
      });
      // A list, a notice or a file of the page's stands just over the box: what the app draws there makes way.
      const over = lies(top + height / 2, 0.1, 0.9), near = !!ground?.hasAttribute('data-stands') || lies(top - NEAR, 0.1, 0.5, 0.9), told = `${over} ${near}`;
      if (told !== covered && !(over && performance.now() < settled)) { covered = told; toApp({ word: 'covered', on: over, near }); }
      // The user has no message box while it is covered, so nothing may leave it so: it looks again until it is free.
      clearTimeout(again);
      if (over) again = setTimeout(soon, COVERED_MS);
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; place(); cover(); }); };
    // A sheet or a window of the page's own comes and goes in a movement: look as it begins and when it is there.
    const around = () => {
      soon();
      for (const wait of [200, 500]) { const timer = setTimeout(() => { timers.delete(timer); soon(); }, wait); timers.add(timer); } // ui-gate-ok: waits, not drawn durations
    };
    const size = new ResizeObserver(soon);
    size.observe(node);
    if (shell) size.observe(shell);
    const stands = new MutationObserver(soon);
    if (ground) stands.observe(ground, { attributes: true, attributeFilter: ['data-stands'] });
    const theme = new MutationObserver(soon);
    theme.observe(root, { attributes: true });
    const over = new MutationObserver(around);
    over.observe(document.body, { childList: true });
    if (shell?.parentElement) over.observe(shell.parentElement, { childList: true }); // setup opens beside the window
    if (shell) over.observe(shell, { attributes: true, attributeFilter: ['data-sheet'] });
    scheme.addEventListener('change', soon);
    // A row of groups or panes scrolls sideways, and the side panel's opening moves it: the box goes with its pane,
    // which keeps its own width in both.
    const rows: HTMLElement[] = [];
    if (pad) for (let row = node.closest<HTMLElement>(ROWS); row; row = row.parentElement?.closest<HTMLElement>(ROWS) ?? null) rows.push(row);
    for (const row of rows) { row.addEventListener('scroll', soon, { passive: true }); size.observe(row); }
    // With the other panel open too the chat has no width left to give: as this one opens, the pane moves and nothing
    // changes its size. It is heard a whole pixel at a time, so its last place is read once it rests.
    let rests: ReturnType<typeof setTimeout> | undefined;
    const unwatch = pad ? watchPlace(node, () => { soon(); clearTimeout(rests); rests = setTimeout(soon, 200); }) : undefined; // ui-gate-ok: a wait, not a drawn duration
    place();
    cover();
    around(); // the sheet this chat was picked from is still on its way out
    return () => {
      unwatch?.();
      clearTimeout(rests);
      size.disconnect(); stands.disconnect(); theme.disconnect(); over.disconnect();
      scheme.removeEventListener('change', soon);
      for (const row of rows) row.removeEventListener('scroll', soon);
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      clearTimeout(again);
      probe.remove();
    };
  }, [shown, pad]);
}
