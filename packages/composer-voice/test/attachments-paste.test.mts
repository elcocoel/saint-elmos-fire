// Orca's text paste rules in Fire's composer. 32 KiB or more becomes a "Pasted text" file; so does
// text that would put the message over 256 KB (the draft's files and images counted as Orca counts blocks); over
// 16 MiB is refused with Orca's words; everything else is typed into Fire's box. No DOM.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

import {
  CLIPBOARD_TEXT_TOO_LARGE_ERROR,
  draftBlocksTooLarge,
  isNativeChatLongPaste,
  measureUtf8ByteLength,
  nativeChatTextPaste,
  pastedTextTooLargeNotice,
} from '../src/orca/components/native-chat/paste/native-chat-long-paste.ts';
import { attachmentLabel } from '../src/orca/components/native-chat/attachments/chips/native-chat-image-attachment.ts';

// ComposerAttachments.tsx imports stylesheets; ESM has no CSS, so they load as empty modules here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const empty = { value: '', selectionStart: 0, selectionEnd: 0, attachments: [] as { path: string }[] };
const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments/1f2f7ee5-5282-4153-8cda-babeec0885dd';

test("Orca's threshold: 32 KiB of characters or of UTF-8 bytes", () => {
  assert.equal(isNativeChatLongPaste('a'.repeat(32 * 1024 - 1)), false);
  assert.equal(isNativeChatLongPaste('a'.repeat(32 * 1024)), true);
  assert.equal(isNativeChatLongPaste('é'.repeat(16 * 1024)), true, '16 Ki two-byte letters are 32 KiB');
  assert.equal(isNativeChatLongPaste('é'.repeat(16 * 1024 - 1)), false);
  assert.deepEqual(measureUtf8ByteLength('a😀é'), { byteLength: 7, exceededLimit: false });
});

test('a short paste is typed; a long one becomes a file; over 16 MiB is refused', () => {
  assert.equal(nativeChatTextPaste('hello', empty), 'type');
  assert.equal(nativeChatTextPaste('x'.repeat(40 * 1024), empty), 'file');
  assert.deepEqual(nativeChatTextPaste('x'.repeat(16 * 1024 * 1024 + 1), empty), { notice: CLIPBOARD_TEXT_TOO_LARGE_ERROR });
  assert.equal(CLIPBOARD_TEXT_TOO_LARGE_ERROR, 'Clipboard text is too large for this paste target.');
});

test('a short paste that would put the message over 256 KB becomes a file too', () => {
  const draft = { ...empty, value: 'y'.repeat(250 * 1024), selectionStart: 10, selectionEnd: 10 };
  assert.equal(nativeChatTextPaste('z'.repeat(8 * 1024), draft), 'file');
  assert.equal(nativeChatTextPaste('z'.repeat(1024), draft), 'type');
  // The selection is replaced, as a paste replaces it.
  const selected = { ...draft, selectionStart: 0, selectionEnd: 200 * 1024 };
  assert.equal(nativeChatTextPaste('z'.repeat(8 * 1024), selected), 'type');
  // With no chat to store it in: Orca's refusal.
  assert.deepEqual(nativeChatTextPaste('z'.repeat(8 * 1024), draft, false), { notice: pastedTextTooLargeNotice() });
  assert.equal(nativeChatTextPaste('x'.repeat(40 * 1024), empty, false), 'type', 'long but within the limit: typed when it cannot be a file');
});

test("the draft's files and images count as Orca counts its blocks", () => {
  const files = Array.from({ length: 64 }, (_, i) => ({ path: `${STORE}/${'n'.repeat(4500)}-${i}.txt` }));
  assert.equal(draftBlocksTooLarge('short', files.slice(0, 2)), false);
  assert.equal(draftBlocksTooLarge('short', files), true, "the files' @paths go in the words");
  assert.equal(draftBlocksTooLarge('', [{ path: `${STORE}/a.png` }]), false);
});

test('the stored paste is orca-paste-…txt, labelled "Pasted text"', async () => {
  const { pastedTextIntake } = await import('../src/ComposerAttachments.tsx');
  const intake = pastedTextIntake('words');
  assert.match(intake.name, /^orca-paste-\d+-[0-9a-f-]+\.txt$/);
  assert.equal(intake.label, 'Pasted text');
  assert.equal(intake.preview, null);
  assert.equal(attachmentLabel(intake.name), 'Pasted text');
  assert.equal(await (intake.blob as Blob).text(), 'words');
});
