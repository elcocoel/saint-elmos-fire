// A photo whose upload the line cut off (signal lost, the computer briefly away, a locked phone) goes up by itself once the
// line is back, and the send waiting with it goes then: once, in its own chat. What was refused keeps its notice and
// Retry. The real intake, uploader and cache; a fake fetch is the engine, a fake feed says the line is back.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test, { after, beforeEach } from 'node:test';

import type { DraftAttachment } from '../src/ComposerAttachments.tsx';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture.ts';

// The composer module brings stylesheets; here they are empty modules.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const scope = globalThis as Record<string, unknown>;
scope.window ??= globalThis;
scope.location = { href: 'http://127.0.0.1/' };
const feed = fakeViewFeed(scope);
const { onViewChange } = await import('@elmo/ui/view-changes');
const { attachFiles } = await import('../src/ComposerAttachments.tsx');
const {
  clearNativeChatPendingAttachmentsForTests,
  nativeChatPendingAttachmentSnapshot,
  removeNativeChatPendingAttachment,
  retryNativeChatPendingAttachment,
  waitForPending,
} = await import('../src/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts');

const CHAT = 'claude_a';
const PHOTO = { blob: new Blob([new Uint8Array(900_000)], { type: 'image/jpeg' }), name: 'Photo.jpg', preview: null };
const gone = () => { throw new TypeError('Load failed'); };
const refused = (status: number, error: string) => new Response(JSON.stringify({ ok: false, error }), { status });

/** The engine: every call it answered, and what goes wrong with a call (nothing, unless a test says). */
let calls: { chat: string; step: string; uploadId?: string }[] = [];
let wrong: (step: string) => Response | void = () => {};
let uploads = 0;
scope.fetch = async (url: string, init?: RequestInit) => {
  const [chat, , step] = String(url).split('/').slice(-3) as [string, string, string];
  if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const answer = wrong(step);
  const body = JSON.parse(String(init?.body ?? '{}'));
  calls.push({ chat, step, uploadId: body.uploadId });
  if (answer) return answer;
  if (step === 'start') uploads += 1;
  return new Response(JSON.stringify({ ok: true, uploadId: `u${uploads}`, path: `/store/${body.uploadId}/Photo.jpg`, name: 'Photo.jpg' }), { status: 200 });
};
const moment = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));
const steps = (step: string) => calls.filter((call) => call.step === step).length;
const chips = () => nativeChatPendingAttachmentSnapshot(CHAT);
const lineIsBack = async () => { wrong = () => {}; feed.emit('attachments'); await moment(); };

const closeFeed = onViewChange('test', () => {}); // the page's feed is open, as the window keeps it
after(() => closeFeed());
beforeEach(() => { clearNativeChatPendingAttachmentsForTests(); calls = []; wrong = () => {}; uploads = 0; });

function attach() {
  const draft: { chat: string; file: DraftAttachment }[] = [];
  const said: string[] = [];
  attachFiles(CHAT, [PHOTO], (chat, file) => draft.push({ chat, file }), (text) => said.push(text));
  return { draft, said };
}

for (const [when, step] of [['before anything got through', 'start'], ['in the middle of the photo', 'append'], ['at its last step', 'commit']] as const) {
  test(`the line drops ${when}: the photo goes up when it is back, and the waiting send takes it, once`, async () => {
    wrong = (now) => (now === step ? gone() : undefined);
    const { draft, said } = attach();
    const pressed = waitForPending(CHAT, 60); // a send pressed while it uploads; its bound passes while the line is down
    let went: string | null = null;
    void pressed.then((wait) => { went = wait.state; });
    await moment(150);
    assert.deepEqual([went, said, chips().map((chip) => [chip.pending, Boolean(chip.failed)])], [null, [], [[true, false]]],
      'the send still waits, nobody is asked for anything, and the chip is the uploading one');
    await lineIsBack();
    const wait = await pressed;
    assert.equal(wait.state, 'settled');
    assert.equal(wait.settled.length, 1);
    assert.deepEqual(draft.map(({ chat, file }) => [chat, file.path]), [[CHAT, wait.settled[0]!.path]], 'one photo, in its own chat');
    assert.ok(calls.every((call) => call.chat === CHAT));
    const done = calls.length;
    feed.emit('attachments');
    await moment();
    assert.equal(calls.length, done, 'a stored photo is not sent again');
    assert.equal(chips().length, 0);
  });
}

test('the engine started again and no longer holds the upload, or its answer broke off: the photo starts over', async () => {
  for (const answer of [() => refused(404, 'Attachment upload was not found'), () => new Response('{"ok":tr', { status: 200 }), () => refused(502, 'Orca did not answer.')]) {
    clearNativeChatPendingAttachmentsForTests();
    wrong = (step) => (step === 'commit' ? answer() : undefined);
    const { draft, said } = attach();
    await moment();
    assert.equal(draft.length, 0);
    await lineIsBack();
    assert.deepEqual([draft.length, said], [1, []]);
    assert.match(draft[0]!.file.path, /^\/store\/u\d+\/Photo\.jpg$/);
  }
});

test('a refused photo fails at once, with its reason and Retry, and is not tried again', async () => {
  for (const answer of [refused(413, 'Photo.jpg is too big'), refused(422, 'Orca refused it'), refused(403, 'That chat is outside FIRE_ALLOWED_CHATS.')]) {
    clearNativeChatPendingAttachmentsForTests();
    calls = [];
    wrong = (step) => (step === 'start' ? answer : undefined);
    const { said } = attach();
    const pressed = waitForPending(CHAT, 1000);
    assert.equal((await pressed).state, 'failed');
    assert.equal(said.length, 1);
    assert.equal(chips()[0]?.failed, true);
    wrong = () => {};
    feed.emit('attachments');
    await moment();
    assert.equal(steps('start'), 1);
    retryNativeChatPendingAttachment(CHAT, chips()[0]!.id);
    await moment();
    assert.equal(chips().length, 0, 'Retry works as before');
  }
});

test('× while the photo waits for the line: it is never sent, and the send goes', async () => {
  wrong = () => gone();
  const { draft, said } = attach();
  const pressed = waitForPending(CHAT, 1000);
  await moment();
  assert.equal(removeNativeChatPendingAttachment(CHAT, chips()[0]!.id), true);
  assert.deepEqual(await pressed, { state: 'settled', settled: [] });
  await lineIsBack();
  assert.deepEqual([draft, said, calls], [[], [], []]);
});

test('an upload that gets through and breaks every time ends in the notice, not in a loop', async () => {
  const { uploadUntilStored } = await import('../src/upload-again.ts');
  wrong = (step) => (step === 'append' ? gone() : undefined);
  await assert.rejects(uploadUntilStored(CHAT, PHOTO.blob, PHOTO.name, new AbortController().signal, () => {}, 2), /Load failed/);
  assert.equal(steps('start'), 5);
  // A line that is simply down is another matter: it waits as long as that takes.
  let tries = 0;
  wrong = () => (++tries > 40 ? undefined : gone());
  assert.match((await uploadUntilStored(CHAT, PHOTO.blob, PHOTO.name, new AbortController().signal, () => {}, 1)).path, /Photo\.jpg$/);
});

test('a phone that was locked: the send waiting for its photo does not give up as the page wakes', async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const real = scope.fetch as typeof fetch;
  scope.fetch = async (url: string, init?: RequestInit) => { if (String(url).endsWith('/commit')) await hold; return real(url, init); };
  const clock = Date.now;
  try {
    attach();
    let went: string | null = null;
    const pressed = waitForPending(CHAT, 600);
    void pressed.then((wait) => { went = wait.state; });
    await moment(20);
    Date.now = () => clock() + 600_000; // ten minutes pass in the pocket, then its timers run
    await moment(700);
    assert.equal(went, null);
    release();
    assert.equal((await pressed).state, 'settled');
  } finally {
    Date.now = clock;
    scope.fetch = real;
  }
});
