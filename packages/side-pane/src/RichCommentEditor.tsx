import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Code, Link, ListBullets, ListChecks, ListNumbers, Quotes, TextB, TextH, TextItalic, TextStrikethrough } from '@phosphor-icons/react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { ariaShortcut, getShortcutState, shortcutPlatform, subscribeToShortcuts } from '@elmo/ui/shortcuts';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { Tooltip } from '@elmo/ui/Tooltip';
import { clipboardMarkdown, commentEditorExtensions, commentMarkdown } from './comment-editor-extensions';
import { webLink } from './list-with-details';
import './rich-comment-editor.css';

export type CommentEditorProps = {
  label: string;
  placeholder?: string;
  submitLabel: string;
  busy: boolean;
  onSubmit: (trigger: HTMLButtonElement, markdown: string, clear: () => void) => void;
};

const controls = [
  { node: 'heading', label: 'Heading', Icon: TextH, run: (editor: Editor) => editor.chain().focus().toggleHeading({ level: 2 }).run() },
  { node: 'bold', label: 'Bold', Icon: TextB, run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { node: 'italic', label: 'Italic', Icon: TextItalic, run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { node: 'strike', label: 'Strikethrough', Icon: TextStrikethrough, run: (editor: Editor) => editor.chain().focus().toggleStrike().run() },
  { node: 'bulletList', label: 'Bullet list', Icon: ListBullets, run: (editor: Editor) => editor.chain().focus().toggleBulletList().run() },
  { node: 'orderedList', label: 'Numbered list', Icon: ListNumbers, run: (editor: Editor) => editor.chain().focus().toggleOrderedList().run() },
  { node: 'taskList', label: 'Checklist', Icon: ListChecks, run: (editor: Editor) => editor.chain().focus().toggleTaskList().run() },
  { node: 'blockquote', label: 'Quote', Icon: Quotes, run: (editor: Editor) => editor.chain().focus().toggleBlockquote().run() },
  { node: 'link', label: 'Link', Icon: Link },
  { node: 'code', label: 'Inline code', Icon: Code, run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
] satisfies { node: string; label: string; Icon: typeof Code; run?: (editor: Editor) => boolean }[];

export default function RichCommentEditor({ label, placeholder, submitLabel, busy, onSubmit }: CommentEditorProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [generation, setGeneration] = useState(0);
  const [hasText, setHasText] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);
  useSyncExternalStore(subscribeToShortcuts, getShortcutState);
  const platform = shortcutPlatform();
  const editor: Editor | null = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: commentEditorExtensions,
    editable: !busy,
    editorProps: {
      attributes: {
        class: 'fm-view-text-area fm-rich-comment', role: 'textbox', 'aria-label': label,
        'aria-multiline': 'true', 'aria-required': 'true', ...(placeholder ? { 'aria-placeholder': placeholder } : {}),
      },
    },
    onUpdate: ({ editor }) => setHasText(!!editor.getText().trim()),
  }, [generation]);

  useEffect(() => { editor?.setEditable(!busy, false); }, [busy, editor]);
  const active = useEditorState({ editor, selector: ({ editor }) => controls.map(control => !!editor?.isActive(control.node)) });

  function format(control: typeof controls[number]) {
    if (!editor || busy) return;
    if (control.run) control.run(editor);
    else {
      setLinkInvalid(false);
      setLink(editor.getAttributes('link').href ?? '');
    }
  }

  function closeLink() {
    setLink(null);
    editor?.commands.focus();
  }

  function applyLink() {
    if (!editor || link === null || busy) return;
    const href = webLink(link.trim());
    if (!href) { setLinkInvalid(true); return; }
    if (editor.state.selection.empty && !editor.isActive('link')) {
      editor.chain().focus().insertContent({ type: 'text', text: link.trim(), marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLink(null);
  }

  // The comment's keys run these commands (the window as data), on the comment that holds the key.
  const editorArea = useRef<HTMLDivElement>(null);
  useScopedCommands('comment', editorArea, {
    'comment.format': { description: 'Format the comment as its toolbar does: heading, bold, italic, strike, bulletList, orderedList, taskList, blockquote, link or code.',
      properties: { mark: { type: 'string', enum: controls.map(item => item.node), description: 'Which format.' } }, required: ['mark'],
      run: (args, context) => {
        const control = controls.find(item => item.node === args.mark);
        if (!editor || busy || !control) return fail('unavailable', 'The comment can’t take that now.');
        if (!context.key?.event.repeat) format(control);
        return ok({ said: `${control.label}.` });
      } },
    'comment.submit': { description: 'Post the comment (Post Comment).', run: (_args, context) => {
      if (!editor || busy) return fail('unavailable', 'The comment can’t be posted now.');
      if (!context.key?.event.repeat && !button.current?.disabled) button.current?.form?.requestSubmit(button.current);
      return ok({ said: 'The comment is posted.' });
    } },
  });

  return <form className="fm-list-detail-composer fm-comment-composer" onSubmit={event => {
    event.preventDefault();
    if (!editor || !button.current || !hasText || busy || link !== null) return;
    onSubmit(button.current, commentMarkdown.serialize(editor.getJSON()), () => {
      setHasText(false);
      setGeneration(value => value + 1);
    });
  }}>
    <div className="fm-list-markdown-toolbar" role="group" aria-label="Formatting">
      {controls.map((item, index) => <Tooltip key={item.node} label={item.label} side="top">
        <button className="fm-ws-action" type="button" aria-label={item.label} aria-pressed={active?.[index] ?? false}
          aria-keyshortcuts={ariaShortcut('comment.' + item.node)}
          disabled={!editor || busy} onMouseDown={event => event.preventDefault()} onClick={() => format(item)}>
          <item.Icon size={15} aria-hidden />
        </button>
      </Tooltip>)}
    </div>
    {link !== null && <div className="fm-comment-link">
      <input autoFocus aria-label="Link address" aria-invalid={linkInvalid || undefined} inputMode="url" placeholder="https://"
        value={link} disabled={busy} onChange={event => { setLink(event.target.value); setLinkInvalid(false); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); applyLink(); }
          if (event.key === 'Escape') { event.stopPropagation(); closeLink(); }
        }} />
      <button type="button" disabled={busy} onClick={applyLink}>Apply link</button>
      {editor?.isActive('link') && <button type="button" disabled={busy} onClick={() => {
        editor?.chain().extendMarkRange('link').unsetLink().run();
        closeLink();
      }}>Remove link</button>}
      <button type="button" onClick={closeLink}>Cancel</button>
      {linkInvalid && <span role="status">Enter an http or https address.</span>}
    </div>}
    <div ref={editorArea} onPasteCapture={event => {
      if (!editor || busy || editor.state.selection.$from.parent.type.spec.code) return;
      const markdown = clipboardMarkdown(event.clipboardData);
      const nodes = markdown && commentMarkdown.parse(markdown).content;
      if (nodes?.length && editor.commands.insertContent(nodes)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}><EditorContent editor={editor} /></div>
    <div className="fm-list-action-buttons">
      <button ref={button} type="submit" data-appearance="primary" aria-keyshortcuts={ariaShortcut('comment.submit')}
        disabled={busy || !hasText || link !== null}>{submitLabel}</button>
    </div>
  </form>;
}
