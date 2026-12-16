import { useEffect } from 'react';
import { readReadingPreferences } from './reading-preferences';
import { shortcutPlatform } from './shortcuts';

let primary = '';
const MAX_SELECTION = 64 * 1024;
export const readPrimarySelection = () => primary;
export function recordPrimarySelection(text: string) {
  if (text) primary = text.slice(0, MAX_SELECTION);
}
export function middleClickPasteEnabled(platform = shortcutPlatform()): boolean {
  return readReadingPreferences().middleClickPaste ?? platform !== 'win32';
}

function textField(element: unknown): element is HTMLTextAreaElement | HTMLInputElement {
  return element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement
    && ['text', 'search', 'tel', 'url'].includes(element.type);
}

export function usePrimarySelectionPaste() {
  useEffect(() => {
    const select = () => {
      if (!middleClickPasteEnabled()) return;
      const active = document.activeElement;
      if (active?.closest('.xterm, input[type=password]')) return;
      if (textField(active)) recordPrimarySelection(active.value.slice(active.selectionStart ?? 0, active.selectionEnd ?? 0));
      else recordPrimarySelection(document.getSelection()?.toString() ?? '');
    };
    const paste = (event: MouseEvent) => {
      if (!event.isTrusted || event.button !== 1 || !primary || !middleClickPasteEnabled()) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest('.xterm, .monaco-editor')) return;
      if (textField(target) && !target.readOnly && !target.disabled) {
        event.preventDefault();
        target.focus();
        target.setRangeText(primary, target.selectionStart ?? target.value.length, target.selectionEnd ?? target.value.length, 'end');
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: primary }));
      } else if (target.isContentEditable) {
        event.preventDefault();
        target.closest<HTMLElement>('[contenteditable]')?.focus();
        document.execCommand('insertText', false, primary);
      }
    };
    document.addEventListener('selectionchange', select);
    document.addEventListener('auxclick', paste, true);
    return () => {
      document.removeEventListener('selectionchange', select);
      document.removeEventListener('auxclick', paste, true);
    };
  }, []);
}
