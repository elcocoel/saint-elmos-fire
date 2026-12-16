import assert from 'node:assert/strict';
import test from 'node:test';
import { Editor } from '@tiptap/react';
import { clipboardMarkdown, commentEditorExtensions, commentMarkdown } from '../src/comment-editor-extensions';

const cases = [
  ['bold', '**Draft**', 'paragraph', 'bold', /\*\*Edited\*\*/],
  ['italic', '*Draft*', 'paragraph', 'italic', /\*Edited\*/],
  ['strikethrough', '~~Draft~~', 'paragraph', 'strike', /~~Edited~~/],
  ['bullets', '- Draft\n- Next', 'bulletList', undefined, /[-*+] Edited\n[-*+] Next/],
  ['numbered list', '1. Draft\n2. Next', 'orderedList', undefined, /1\. Edited\n2\. Next/],
  ['checklist', '- [x] Draft\n- [ ] Next', 'taskList', undefined, /- \[x\] Edited\n- \[ \] Next/],
  ['inline code', '`Draft`', 'paragraph', 'code', /`Edited`/],
  ['code block', '```txt\nDraft\n```', 'codeBlock', undefined, /```txt\nEdited\n```/],
  ['link', '[Draft](https://example.com)', 'paragraph', 'link', /\[Edited\]\(https:\/\/example\.com\)/],
  ['quote', '> Draft', 'blockquote', undefined, /> Edited/],
] as const;

for (const [name, markdown, block, mark, expected] of cases) {
  test(`comment editor round-trips ${name} through an edit`, () => {
    const editor = new Editor({ element: null, extensions: commentEditorExtensions, content: commentMarkdown.parse(markdown) });
    try {
      assert.equal(editor.state.doc.firstChild?.type.name, block);
      let draftPosition: number | undefined;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Draft') draftPosition = pos;
      });
      assert.notEqual(draftPosition, undefined);
      const pos = draftPosition!;
      const draft = editor.state.doc.nodeAt(pos)!;
      if (mark) assert.ok(draft.marks.some(candidate => candidate.type.name === mark));
      const edited = editor.schema.text('Edited', draft.marks);
      editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + draft.nodeSize, edited));
      const serialized = commentMarkdown.serialize(editor.getJSON());
      assert.match(serialized.trim(), expected);
      assert.deepEqual(editor.schema.nodeFromJSON(commentMarkdown.parse(serialized)).toJSON(), editor.getJSON());
    } finally {
      editor.destroy();
    }
  });
}

test('comment paste recognizes Markdown and leaves ordinary and rich clipboard data to the editor', () => {
  const clipboard = (values: Record<string, string>) => ({ getData: (type: string) => values[type] ?? '' });
  assert.equal(clipboardMarkdown(clipboard({ 'text/markdown': '*styled*', 'text/html': '<p>fallback</p>' })), '*styled*');
  assert.equal(clipboardMarkdown(clipboard({ 'text/plain': '- [x] Done\n- [ ] Next' })), '- [x] Done\n- [ ] Next');
  assert.equal(clipboardMarkdown(clipboard({ 'text/plain': '# literal', 'text/html': '<p># literal</p>' })), undefined);
  assert.equal(clipboardMarkdown(clipboard({ 'text/plain': 'One line\nAnother line' })), undefined);
});
