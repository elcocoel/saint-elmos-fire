import { TaskItem, TaskList } from '@tiptap/extension-list';
import { MarkdownManager } from '@tiptap/markdown';
import type { AnyExtension } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

const formatting = new Set(['blockquote', 'bold', 'bulletList', 'code', 'codeBlock', 'heading', 'italic', 'orderedList', 'paragraph', 'strike']);

function editingKeysOnly(extension: AnyExtension): AnyExtension {
  return extension.extend({
    addKeyboardShortcuts() {
      // Keep editing behavior such as Backspace in quotes and code blocks. Fire handles formatting chords.
      return Object.fromEntries(Object.entries(this.parent?.() ?? {}).filter(([key]) => !key.startsWith('Mod-')));
    },
  });
}

const commentStarterKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map(extension => formatting.has(extension.name) ? editingKeysOnly(extension) : extension);
  },
}).configure({
  link: { openOnClick: false },
  trailingNode: false,
  underline: false,
});

export const commentEditorExtensions = [commentStarterKit, editingKeysOnly(TaskList), TaskItem.configure({ nested: true })];

// The Markdown tokenizer registry is shared for this schema. Opening a new draft does not register it again.
export const commentMarkdown = new MarkdownManager({ extensions: commentEditorExtensions, markedOptions: { gfm: true } });

export function clipboardMarkdown(data: Pick<DataTransfer, 'getData'>) {
  const markdown = data.getData('text/markdown');
  if (markdown) return markdown;
  if (data.getData('text/html')) return;
  const plain = data.getData('text/plain');
  if (/^ {0,3}(?:#{1,6} |[-+*] |\d+[.)] |>\s|```|~~~)|\*[^*\n]+\*|_[^_\n]+_|~~|`|\]\(/m.test(plain)) return plain;
}
