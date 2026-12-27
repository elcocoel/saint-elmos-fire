/**
 * Orca's typing behaviours on Fire's composer textarea, nothing visible: the composer keeps its own field, look and
 * fit, and these listen on the document for keys and pastes that land in `.se-composer-textarea`.
 *
 *   - IME guard: while an input method composes (a Japanese, Chinese, Korean or Vietnamese candidate open), the keys
 *     are the input method's. Orca's composer keydown returns first thing on `isComposing() ||
 *     nativeEvent.isComposing || keyCode === 229` and stops Enter's default
 *     (use-native-chat-composer-keydown.ts @ 6c21a7f; the test in ime-composition-keyboard-event.ts). Fire's keys are
 *     spread over several listeners (the lifted Enter-to-send, the @ and / pickers), so the guard stops the key
 *     before any of them sees it. The page's own shortcuts run on the window, before this, and already skip a
 *     composing key (@elmo/ui/shortcuts).
 *   - Markdown lists: Shift+Enter on a list item starts the next item (renumbered), and on an empty item ends the
 *     list; Tab and Shift+Tab nest and unnest the item at the caret. Orca's markdownKeyEdit, as Orca's composer calls
 *     it (applyMarkdownKey in use-native-chat-composer-keydown.ts @ 6c21a7f): after an open picker has had the key,
 *     never with Alt, Cmd or Ctrl. Plain Enter still sends, as in Orca; Fire passes it no other key (the arrows, a
 *     phone's Return), so those keep their meaning. Inside a fenced code block the same two keys keep the line's
 *     indent and indent the lines, as Orca's do. The edit is one typed change, so one Undo takes it back.
 *   - Hidden characters: pasted text loses what hides words from the person reading it (Unicode tags, zero-width
 *     runs, direction overrides, stray selectors and controls), read against the draft around the caret, and the
 *     composer says what went in Orca's words. Orca's stripHiddenPromptCharacters and its notice, as Orca's paste
 *     calls them (NativeChatPromptEditor.tsx, use-native-chat-pasted-text-file.ts @ 6c21a7f). A paste that becomes a
 *     file or carries an image is ComposerAttachments.tsx's, which strips it first the same way; the plain text it
 *     leaves to the field is stripped here. A clean paste is left to the browser, as before.
 */
import { useEffect } from 'react';
import { isImeOwnedKeyboardEvent } from './orca/lib/text-input/ime/ime-composition-keyboard-event';
import {
  applyMarkdownTextEdit,
  markdownKeyEdit,
  type MarkdownTextEdit,
} from './orca/shared/native-chat/input/composer/native-chat-markdown-line-edits';
import {
  hiddenCharacterRemovalNotice,
  mayHideCharacters,
  stripHiddenPromptCharacters,
  textAround,
  type HiddenCharacterRemoval,
} from './orca/shared/text/prompt-hidden-characters';

/** Fire's composer field (the lifted TextComposerWidget's textarea). */
const COMPOSER_FIELD = 'textarea.se-composer-textarea';

/** The composer field an event landed in, or null. */
function composerField(target: EventTarget | null): HTMLTextAreaElement | null {
  const element = target as Element | null;
  return element && typeof element.matches === 'function' && element.matches(COMPOSER_FIELD)
    ? (element as HTMLTextAreaElement)
    : null;
}

/** Fields an input method is composing in, between compositionstart and compositionend (Orca's composing ref). */
const composing = new WeakSet<EventTarget>();

export function composerComposition(event: Pick<Event, 'type' | 'target'>): void {
  const field = composerField(event.target);
  if (!field) return;
  if (event.type === 'compositionstart') composing.add(field);
  else composing.delete(field);
}

type KeyEvent = Pick<KeyboardEvent, 'target' | 'key' | 'keyCode' | 'isComposing' | 'preventDefault' | 'stopImmediatePropagation'>;

/** The input method's key: nothing of Fire's sees it, and Enter never sends. True when it was taken. */
export function composerImeKey(event: KeyEvent): boolean {
  const field = composerField(event.target);
  if (!field || !(composing.has(field) || isImeOwnedKeyboardEvent(event))) return false;
  // IME Enter commits composition; never pick a suggestion or submit a partial draft.
  if (event.key === 'Enter') event.preventDefault();
  event.stopImmediatePropagation();
  return true;
}

/** Puts `text` over `from`..`to` as typing does (execCommand, so Undo takes it back), else as a write with an input
 *  event; the caret goes to the end of it. */
function typeOver(field: HTMLTextAreaElement, from: number, to: number, text: string): void {
  const next = field.value.slice(0, from) + text + field.value.slice(to);
  field.setSelectionRange(from, to);
  const doc = field.ownerDocument;
  const typed = text ? doc.execCommand?.('insertText', false, text) : doc.execCommand?.('delete');
  if (!typed || field.value !== next) {
    const setter = typeof HTMLTextAreaElement === 'undefined'
      ? undefined
      : Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(field, next); else field.value = next;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  field.setSelectionRange(from + text.length, from + text.length);
}

/** An edit's sorted changes as one typed change over the span they cover, then its selection. */
function applyEdit(field: HTMLTextAreaElement, edit: MarkdownTextEdit): void {
  const value = field.value;
  const next = applyMarkdownTextEdit(value, edit);
  const from = edit.changes[0]!.from;
  const to = edit.changes[edit.changes.length - 1]!.to;
  typeOver(field, from, to, next.slice(from, next.length - (value.length - to)));
  field.setSelectionRange(edit.selection.start, edit.selection.end);
}

type ListKeyEvent = Pick<KeyboardEvent,
  'target' | 'key' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey' | 'isComposing' | 'defaultPrevented' | 'preventDefault'>;

/** Shift+Enter, Tab or Shift+Tab on a Markdown list line (or in a fenced code block): Orca's edit. True when taken. */
export function composerListKey(event: ListKeyEvent): boolean {
  const field = composerField(event.target);
  const { key, shiftKey } = event;
  if (!field || event.defaultPrevented || field.disabled || field.readOnly) return false;
  if (key !== 'Tab' && !(key === 'Enter' && shiftKey)) return false;
  if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return false;
  // A list is open over the box (ComposerMenu points the field at it): its keys are its own, as Orca's open picker's.
  if (field.hasAttribute('aria-controls')) return false;
  const edit = markdownKeyEdit(field.value, field.selectionStart, field.selectionEnd, key, shiftKey);
  if (!edit) return false;
  event.preventDefault();
  applyEdit(field, edit);
  return true;
}

/** Orca's words for what a strip removed (its English, as Orca's translate falls back to it). */
export function hiddenCharactersNotice(removed: HiddenCharacterRemoval): string {
  return hiddenCharacterRemovalNotice(removed, (_key, fallback, values) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name] ?? '')));
}

type Draft = Pick<HTMLTextAreaElement, 'value' | 'selectionStart' | 'selectionEnd'>;

/** Pasted text without hidden characters, read against the draft either side of where it goes, as Orca reads it. */
export function stripComposerPaste(field: Draft | null, raw: string): { text: string; removed: HiddenCharacterRemoval | null } {
  return stripHiddenPromptCharacters(raw, field && mayHideCharacters(raw)
    ? textAround(field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0)
    : undefined);
}

type PasteEvent = Pick<ClipboardEvent, 'target' | 'clipboardData' | 'defaultPrevented' | 'preventDefault'>;

/** A text paste into the field with hidden characters in it: typed without them, and said. True when taken. */
export function composerPaste(event: PasteEvent, notify?: (text: string) => void): boolean {
  const field = composerField(event.target);
  if (!field || event.defaultPrevented || field.disabled || field.readOnly) return false;
  const raw = event.clipboardData?.getData('text/plain') ?? '';
  if (!raw) return false;
  const { text, removed } = stripComposerPaste(field, raw);
  if (!removed) return false;
  event.preventDefault();
  typeOver(field, field.selectionStart, field.selectionEnd, text);
  notify?.(hiddenCharactersNotice(removed));
  return true;
}

/** The composers' notice line (the chat lifecycle's notify), from the composer mounted last. */
let notifyComposer: ((text: string) => void) | undefined;

let installs = 0;
let uninstall: (() => void) | null = null;

function install(doc: Document): () => void {
  const keydown = (event: KeyboardEvent) => { composerImeKey(event); };
  // After everything of the composer's own (the pickers in capture, Enter-to-send): what they left.
  const listKey = (event: KeyboardEvent) => { composerListKey(event); };
  // After the attachments' paste (images, files, long text) and the lifted image paste: the text they left.
  const paste = (event: ClipboardEvent) => { composerPaste(event, notifyComposer); };
  doc.addEventListener('compositionstart', composerComposition, true);
  doc.addEventListener('compositionend', composerComposition, true);
  doc.addEventListener('keydown', keydown, true);
  doc.addEventListener('keydown', listKey);
  doc.addEventListener('paste', paste);
  return () => {
    doc.removeEventListener('compositionstart', composerComposition, true);
    doc.removeEventListener('compositionend', composerComposition, true);
    doc.removeEventListener('keydown', keydown, true);
    doc.removeEventListener('keydown', listKey);
    doc.removeEventListener('paste', paste);
  };
}

/** Every composer on the page shares one set of document listeners, there while any composer is mounted. */
export function useComposerTextPieces(notify?: (text: string) => void): void {
  useEffect(() => {
    notifyComposer = notify;
  }, [notify]);
  useEffect(() => {
    if (installs++ === 0) uninstall = install(document);
    return () => {
      if (--installs === 0) { uninstall?.(); uninstall = null; }
    };
  }, []);
}
