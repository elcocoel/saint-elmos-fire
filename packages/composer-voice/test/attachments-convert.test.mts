// A stored file the agent can't see (HEIC, AVIF, camera RAW, TIFF, BMP) brings a small card offering
// to convert it. Convert: each chip becomes the engine's converted copy (pending, "Converting <name>…", then stored); a
// failure brings the original back and says why. Keep as file: the card goes, the file stays as Orca has it.
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

import React, { useState } from 'react';
import TestRenderer from 'react-test-renderer';

import {
  clearConvertOffersForTests,
  convertOfferOf,
  convertOfferWords,
  convertOffered,
  convertTarget,
  convertedName,
  dismissConversion,
  offerConversion,
  requestConversion,
  useOfferedFiles,
  withdrawConversion,
  type ConvertFile,
} from '../src/attachment-convert.ts';
import {
  clearNativeChatPendingAttachmentsForTests,
  nativeChatPendingAttachmentSnapshot,
  waitForPending,
} from '../src/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts';

const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments';
const HEIC: ConvertFile = { path: `${STORE}/11111111-1111-4111-8111-111111111111/IMG_4512.HEIC`, name: 'IMG_4512.HEIC' };
const TIFF: ConvertFile = { path: `${STORE}/22222222-2222-4222-8222-222222222222/scan.tiff`, name: 'scan.tiff' };
const PNG: ConvertFile = { path: `${STORE}/33333333-3333-4333-8333-333333333333/shot.png`, name: 'shot.png' };
const CHAT = 'claude_00000000_0000_0000_0000_0000000000a1';

beforeEach(() => {
  clearConvertOffersForTests();
  clearNativeChatPendingAttachmentsForTests();
});

test('which files are offered, what the copy is called, and the card’s words', () => {
  assert.deepEqual(['a.HEIC', 'b.heif', 'c.avif', 'd.tif', 'e.TIFF', 'f.bmp', 'g.CR3', 'h.dng', 'i.png', 'j.jpg', 'k.webp', 'l.txt'].map(convertTarget),
    ['JPEG', 'JPEG', 'JPEG', 'PNG', 'PNG', 'PNG', 'JPEG', 'JPEG', null, null, null, null]);
  assert.equal(convertedName('IMG_4512.HEIC'), 'IMG_4512.jpg');
  assert.equal(convertedName('scan.tiff'), 'scan.png');
  assert.equal(convertOfferWords([HEIC]), 'IMG_4512.HEIC · Convert to JPEG?');
  assert.equal(convertOfferWords([HEIC, { ...HEIC, path: `${HEIC.path}2`, name: 'IMG_2.heic' }]), '2 files · Convert to JPEG?');
  assert.equal(convertOfferWords([HEIC, TIFF]), '2 files · Convert?');
});

test('one card per chat gathers what came in together; Keep, a removal or a send takes files off it', () => {
  offerConversion(CHAT, HEIC);
  offerConversion(CHAT, PNG); // an image the agent can see is never offered
  offerConversion(CHAT, TIFF);
  offerConversion(CHAT, HEIC); // once each
  assert.deepEqual(convertOfferOf(CHAT)?.files, [HEIC, TIFF]);
  assert.equal(convertOfferOf('codex_other'), null); // per chat
  withdrawConversion(CHAT, HEIC.path);
  assert.deepEqual(convertOfferOf(CHAT)?.files, [TIFF]);
  withdrawConversion(CHAT, TIFF.path);
  assert.equal(convertOfferOf(CHAT), null);
  offerConversion(CHAT, HEIC);
  dismissConversion(CHAT);
  assert.equal(convertOfferOf(CHAT), null);
});

test('Convert: the chip becomes the pending copy ("Converting …"), then the stored copy joins the draft', async () => {
  offerConversion(CHAT, HEIC);
  const removed: string[] = [];
  const settled: ConvertFile[] = [];
  let answer!: (file: ConvertFile) => void;
  convertOffered(CHAT, {
    remove: (path) => removed.push(path),
    settle: (_chat, file) => settled.push(file),
    notify: () => assert.fail('no notice on success'),
    convert: () => new Promise((resolve) => { answer = resolve; }),
  });
  assert.equal(convertOfferOf(CHAT), null); // the card goes at once
  assert.deepEqual(removed, [HEIC.path]);
  const [chip] = nativeChatPendingAttachmentSnapshot(CHAT);
  assert.equal(chip?.pending, true);
  assert.equal(chip?.pendingLabel, 'Converting IMG_4512.HEIC…');
  assert.equal(chip?.pendingName, 'IMG_4512.jpg');
  const waiting = waitForPending(CHAT, 2000); // a send pressed meanwhile waits for the copy
  const copy = { path: `${STORE}/44444444-4444-4444-8444-444444444444/IMG_4512.jpg`, name: 'IMG_4512.jpg' };
  answer(copy);
  assert.deepEqual(await waiting, { state: 'settled', settled: [copy] });
  assert.deepEqual(settled, [copy]);
});

test('a failed conversion brings the original back and says why; the waiting send is not sent', async () => {
  offerConversion(CHAT, HEIC);
  const settled: ConvertFile[] = [];
  const notices: string[] = [];
  let refuse!: (error: Error) => void;
  convertOffered(CHAT, {
    remove: () => {},
    settle: (_chat, file) => settled.push(file),
    notify: (text) => notices.push(text),
    convert: () => new Promise((_resolve, reject) => { refuse = reject; }),
  });
  const waiting = waitForPending(CHAT, 2000);
  refuse(new Error("IMG_4512.HEIC couldn't be converted."));
  assert.equal((await waiting).state, 'failed');
  assert.deepEqual(settled, [HEIC]);
  assert.deepEqual(notices, ["IMG_4512.HEIC couldn't be converted."]);
});

test('the engine call: POST …/attachments/convert with the path and name; its refusal in its own words', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const ok = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, path: `${STORE}/5/IMG_4512.jpg`, name: 'IMG_4512.jpg' }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await requestConversion(CHAT, HEIC, undefined, ok), { path: `${STORE}/5/IMG_4512.jpg`, name: 'IMG_4512.jpg' });
  assert.equal(calls[0]!.url, `/api/chats/${CHAT}/attachments/convert`);
  assert.equal(calls[0]!.init.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { path: HEIC.path, name: HEIC.name });
  const refused = (async () => new Response(JSON.stringify({ ok: false, error: 'That file is no longer in this chat\'s attachments. Attach it again.' }), { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(requestConversion(CHAT, HEIC, undefined, refused), /no longer in this chat's attachments/);
});

test('the card stays though the offer comes a render before Fire\'s draft holds the file; a send takes it away', async () => {
  // The real order (attachFiles): an upload settles outside any React event, the file goes into Fire's draft (a
  // batched state update) and the offer is made (a store write, rendered first). Live, the card never showed.
  const env = globalThis as Record<string, unknown>;
  const actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  let api: { settle: (file: ConvertFile) => void; send: () => void; held: readonly ConvertFile[]; offered: readonly ConvertFile[] } | undefined;
  function Host() {
    const [attachments, setAttachments] = useState<ConvertFile[]>([]);
    const offered = useOfferedFiles(CHAT, attachments);
    api = {
      settle: (file) => {
        setAttachments((held) => [...held, file]);
        offerConversion(CHAT, file);
      },
      send: () => setAttachments([]),
      held: attachments,
      offered,
    };
    return null;
  }
  const settle = async (run: () => void, drawn: () => boolean) => {
    await Promise.resolve().then(run);
    for (const end = Date.now() + 60_000; !drawn() && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 2));
    await new Promise((resolve) => setTimeout(resolve, 30)); // and what that render sets off: the card must outlast it
  };
  const renderer = TestRenderer.create(React.createElement(Host), { unstable_isConcurrent: true });
  try {
    await settle(() => {}, () => api !== undefined);
    await settle(() => api!.settle(HEIC), () => api!.held.length === 1);
    assert.deepEqual(convertOfferOf(CHAT)?.files, [HEIC]);
    assert.deepEqual(api!.offered, [HEIC]);
    await settle(() => api!.settle(TIFF), () => api!.held.length === 2); // attached together: one card
    assert.deepEqual(api!.offered, [HEIC, TIFF]);
    await settle(() => api!.send(), () => convertOfferOf(CHAT) === null && api!.offered.length === 0); // the send took the files: the card goes
    assert.equal(convertOfferOf(CHAT), null);
    assert.deepEqual(api!.offered, []);
  } finally {
    renderer.unmount();
    env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  }
});
