// fire host file: today's message box, worked by Fire for iPhone's own (app-box.ts has the seam and who says what).
//
// The page's composer stays mounted and stays the owner: its draft, its chat, its dictation, its sending. While the
// app's box stands in for it, the dock is kept out of sight in the same place (app-box.css) and this works it as a
// finger would: letters go through the field's own input event, buttons are pressed. What the page writes itself
// (dictated words, a restored draft, a slash command, the box emptied by Send) goes to the app as a change.
'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { sessionScopeKey } from '@/lib/sessions/session-scope';
import { orcaChatEndpoint } from '@/viewmodels/useSwitchBoardVM';
import { attachFiles, fileIntake } from '../ComposerAttachments';
import type { FloorViewModel } from '../ChatFloor';
import { readSavedDraft, writeDraft } from '../draft-keeper';
import { useSelectedDraft } from '../draft-store';
import { withVoiceHome } from '../voice-home';
import { buildVoiceFlowOpacity, buildVoiceFlowPoints } from '@/shared/control-dock-widgets/VoiceSignalIndicator';
import { heardOf } from '@elmo/transcript/orca-transcript';
import { setBoxKeeper, takeFront, toApp, useBoxNow, type AppWord, type Caret } from './app-box';
import { LOOK, modeButton, readDock } from './dock-state';
import { changeBetween } from './text-change';
import { WordsLink } from './words-link';
import './app-box.css';

const FIELD = '.se-composer-textarea';
/** What the page's dock still shows, over the app's box (app-box.css). */
const STANDS = '.fm-attach-strip-host, .fm-convert-offer, .se-composer-error';
const NEAR = 32; // ui-gate-ok: where to look, in CSS pixels over the box
/** How near its foot a chat counts as showing its newest words (follow-the-foot.ts FOOT_THRESHOLD_PX). */
const FOOT = 64; // ui-gate-ok: a scroll distance in CSS pixels, not a drawn size
/** The hold the app's orb makes, told apart from a finger's on the page. */
const HOLD = 7001;
/** "I have all of yours" waits this long for a change to carry it. */
const SEEN_MS = 250; // ui-gate-ok: a wait, not a drawn duration
/** The wave moves with the voice, not with every sample. */
const LEVEL_MS = 33; // ui-gate-ok: a wait, not a drawn duration
/** How often a covered box looks whether it is free. */
const COVERED_MS = 1000; // ui-gate-ok: a wait, not a drawn duration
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
    attributeFilter: ['disabled', 'aria-label', 'aria-pressed', 'data-state', 'data-mode', 'data-transcribing'] });
  return () => { observer.disconnect(); cancelAnimationFrame(frame); };
}

export function AppBox({ vm }: { vm: FloorViewModel }) {
  const box = useBoxNow();
  return box.offered && box.chosen && vm.selectedOrcaChatId ? <Front vm={vm} height={box.height} under={box.under} /> : null;
}

function Front({ vm, height, under }: { vm: FloorViewModel; height: number | null; under: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const notify = useChatLifecycle()?.notify;
  const chat = vm.selectedOrcaChatId!;
  const value = useSelectedDraft(vm, (draft) => draft.value);
  const files = useSelectedDraft(vm, (draft) => draft.attachments.length > 0);
  const voiceHere = withVoiceHome(vm);
  const shown = height !== null;
  const latest = useRef({ vm, notify, files, quiet: false, preview: null as string | null });
  latest.current = { vm, notify, files, quiet: !!vm.audioInterruptEndpoint, preview: voiceHere.dictationPreview };
  const doc = useRef<Doc | null>(null);
  /** The dictated sentence's words are the composer's to rewrite: a caret moved meanwhile waits for its end. */
  const dictated = useRef(false);
  const waits = useRef<(() => void) | null>(null);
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
    const dock = () => slot.current?.parentElement?.querySelector('[data-widget="control-dock"]') ?? null;
    const field = () => dock()?.querySelector<HTMLTextAreaElement>(FIELD) ?? null;
    const press = (selector: string) => dock()?.querySelector<HTMLButtonElement>(selector)?.click();
    let seenSoon: ReturnType<typeof setTimeout> | undefined;
    const caret = (): Caret => {
      const node = field(), length = doc.current?.link.text.length ?? 0;
      return node && node.value === doc.current?.link.text ? [node.selectionStart, node.selectionEnd] : [length, length];
    };
    const open = () => {
      const { drafts, draftScope } = latest.current.vm;
      if (doc.current) left.push(doc.current);
      if (left.length > 8) left.shift();
      doc.current = { id: nextDoc++, chat: latest.current.vm.selectedOrcaChatId!, scope: draftScope, link: new WordsLink(drafts.selected(draftScope).value, true) };
      dictated.current = false;
      toApp({ word: 'open', doc: doc.current.id, chat: doc.current.chat, text: doc.current.link.text, caret: caret() });
    };
    /** What the page wrote itself goes to the app. */
    const tell = (at: Doc, now: string) => {
      if (now === at.link.text) return;
      const [start, end] = field()?.value === now ? [field()!.selectionStart, field()!.selectionEnd] : [now.length, now.length];
      dictated.current = !!latest.current.preview;
      clearTimeout(seenSoon);
      toApp({ word: 'words', doc: at.id, ...at.link.made(changeBetween(at.link.text, now, end)), caret: [start, end] });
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
          waits.current = null;
          if (node) typeInto(node, at.link.text, place);
          if (words(at) !== at.link.text) write(latest.current.vm.drafts, at, at.link.text);
        }
        clearTimeout(seenSoon);
        seenSoon = setTimeout(() => { if (at === doc.current) toApp({ word: 'words', doc: at.id, ...at.link.seen }); }, SEEN_MS);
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
          const text = node.value;
          const put = () => { // unless the words moved on meanwhile: then the caret went with them
            if (at !== doc.current || field() !== node || node.value !== text) return;
            if (place[0] !== node.selectionStart || place[1] !== node.selectionEnd) typeInto(node, text, place);
          };
          waits.current = dictated.current ? put : null;
          if (!dictated.current) put();
          break;
        }
        case 'send':
          if (word.doc !== at?.id) break;
          flushSync(() => {});
          press('.se-composer-send');
          toApp({ word: 'words', doc: at.id, ...at.link.seen });
          break;
        case 'return': {
          const node = field();
          if (word.doc !== at?.id || !node) break;
          flushSync(() => {});
          const key = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
          if (node.dispatchEvent(key)) {
            const start = node.selectionStart;
            typeInto(node, `${node.value.slice(0, start)}\n${node.value.slice(node.selectionEnd)}`, [start + 1, start + 1]);
          }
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
          break;
        }
        case 'mode': { const node = dock(); if (node) modeButton(node, word.mode)?.click(); break; }
        case 'press':
          if (word.what === 'quiet') latest.current.vm.interruptFloor();
          else press({ stop: '.se-composer-turn-stop', model: '.fm-model-trigger', voice: '.fm-voice-chip' }[word.what]);
          break;
        case 'again': open(); break; // the app's end no longer agrees
        case 'touch': // a finger on the app's box is a finger outside the page's lists
          for (const name of ['pointerdown', 'mousedown']) slot.current?.dispatchEvent(new MouseEvent(name, { bubbles: true }));
          break;
        default:
      }
    };
    return { dock, open, hear, tell: () => { if (doc.current) tell(doc.current, words(doc.current)); }, stop: () => clearTimeout(seenSoon) };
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
    waits.current?.();
    waits.current = null;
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
  useEffect(() => {
    const look = () => {
      const node = work.current.dock();
      if (!node) return;
      const now = JSON.stringify(readDock(node, latest.current));
      if (now === said.current) return;
      said.current = now;
      toApp({ word: 'state', ...JSON.parse(now) });
    };
    said.current = '';
    look();
    const node = work.current.dock();
    return node ? watchDock(node, look) : undefined;
  }, [chat, shown, files, !!vm.audioInterruptEndpoint, !!vm.selectedView]);

  // The voice, as Fire's own wave draws it: only while there is one.
  const { voiceSignal, isListening } = voiceHere;
  useEffect(() => {
    if (!shown || !isListening) return;
    let at = 0;
    const tell = () => {
      const now = performance.now();
      if (now - at < LEVEL_MS) return;
      at = now;
      const { trail } = voiceSignal.getSnapshot();
      toApp({ word: 'level', wave: buildVoiceFlowPoints(trail).map(({ y }) => Math.round(y * 100) / 100), part: buildVoiceFlowOpacity(trail) });
    };
    const out = voiceSignal.subscribe(tell);
    return () => { out(); toApp({ word: 'level', wave: [], part: 0 }); };
  }, [shown, isListening, voiceSignal]);

  usePlace(slot, shown);
  useUnder(slot, shown && under);
  return <div ref={slot} className="fm-app-box" data-under={shown && under ? '' : undefined} aria-hidden="true" style={shown ? { height } : undefined} hidden={!shown} />;
}

/**
 * The chat runs on under the app's box, which is glass: its view reaches down to the box's foot, with as much room at its
 * end, so the newest words still rest above the box and every distance to the chat's foot stays what it was.
 */
function useUnder(slot: { current: HTMLDivElement | null }, on: boolean): void {
  useLayoutEffect(() => {
    const column = slot.current?.parentElement;
    if (!on || !column) return;
    let host: HTMLElement | null = null, words: HTMLElement | null = null, told = -1;
    const clear = () => {
      host?.style.removeProperty('margin-bottom');
      for (const name of ['padding-bottom', 'scroll-padding-bottom']) words?.style.removeProperty(name);
    };
    const lay = () => {
      let under = 0;
      for (let at = host?.nextElementSibling; at; at = at.nextElementSibling) under += (at as HTMLElement).offsetHeight ?? 0;
      if (!host || !words || under === told) return;
      // A chat at its newest words stays at them while the box grows; one scrolled up keeps its place.
      const grown = told < 0 ? 0 : under - told;
      const fromFoot = words.scrollHeight - words.scrollTop - words.clientHeight - Math.max(0, grown);
      told = under;
      host.style.marginBottom = `${-under}px`;
      words.style.paddingBottom = words.style.scrollPaddingBottom = `${under}px`;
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
  }, [on]);
}

/** Where the app's box stands, the colours it takes, and whether something of the page lies over its place. */
function usePlace(slot: { current: HTMLDivElement | null }, shown: boolean): void {
  useLayoutEffect(() => {
    const node = slot.current;
    if (!shown || !node) return;
    const root = document.documentElement;
    const probe = document.createElement('span');
    probe.hidden = true;
    node.append(probe);
    const shell = node.closest<HTMLElement>('.fm-shell');
    let foot = -1, look = '', covered = '', frame = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    /** The page's dock, out of sight: its height changes with what it still shows over the box. */
    let dock: HTMLElement | null = null;
    const place = () => {
      const next = node.parentElement?.querySelector<HTMLElement>('[data-widget="control-dock"]') ?? null;
      if (next !== dock) {
        if (dock) size.unobserve(dock);
        dock = next;
        if (dock) size.observe(dock);
      }
      // While typing the box stands on the keyboard, which the app sees itself. Measured as laid out: the keyboard's
      // movement only draws the box elsewhere.
      if (shell && !root.hasAttribute('data-keyboard')) {
        let bottom = node.offsetHeight;
        for (let at: HTMLElement | null = node; at && at !== shell; at = at.offsetParent as HTMLElement | null) bottom += at.offsetTop;
        const next = Math.round(shell.offsetHeight - bottom);
        if (next !== foot) { foot = next; toApp({ word: 'place', foot }); }
      }
      const mode = root.getAttribute('data-constellation-mode');
      const colours = { ...readLook(probe), dark: mode === 'dark' || (mode !== 'light' && scheme.matches) };
      const told = JSON.stringify(colours);
      if (told !== look) { look = told; toApp({ word: 'look', ...colours }); }
    };
    const cover = () => {
      const { left: x, top, width, height } = node.getBoundingClientRect();
      const lies = (y: number, ...parts: number[]) => parts.some((part) => {
        const top_ = document.elementFromPoint(x + width * part, y);
        return !!top_ && top_ !== node && !top_.closest('[data-tab-group-body-id]');
      });
      // A list, a notice or a file of the page's stands just over the box: what the app draws there makes way.
      const over = lies(top + height / 2, 0.1, 0.9), near = !!dock?.querySelector(STANDS) || lies(top - NEAR, 0.1, 0.5, 0.9), told = `${over} ${near}`;
      if (told !== covered) { covered = told; toApp({ word: 'covered', on: over, near }); }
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
    const theme = new MutationObserver(soon);
    theme.observe(root, { attributes: true });
    const over = new MutationObserver(around);
    over.observe(document.body, { childList: true });
    if (shell) over.observe(shell, { attributes: true, attributeFilter: ['data-sheet'] });
    scheme.addEventListener('change', soon);
    place();
    cover();
    around(); // the sheet this chat was picked from is still on its way out
    return () => {
      size.disconnect(); theme.disconnect(); over.disconnect();
      scheme.removeEventListener('change', soon);
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      clearTimeout(again);
      probe.remove();
    };
  }, [shown]);
}
