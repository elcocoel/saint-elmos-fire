// Orca's pane drop. The drop owner (nearest owner, copy/none, untrusted drops ignored, 256 files at
// most, deliveries in order), Orca's page guard, the overlay's hover rules, the refusal's words, and a pane's claim
// (an unfocused pane is focused first, the files go to that pane's chat). No DOM: plain objects stand in for events.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

import { attachOsFileDropOwner, createOsFileDropSequence, OS_FILE_DROP_OWNER_ATTRIBUTE } from '../src/orca/hooks/use-os-file-drop-owner.ts';
import { hasNativeFileDragTypes, hasOsFileDragTypes, installOsFileDropCancellationGuard } from '../src/orca/lib/os-file-drop-cancellation-guard.ts';
import { nativeFileDropRejectionNotice } from '../src/orca/lib/native-file-drop-rejection-message.ts';
import { makeNativeChatPaneFileDropHandlers, type NativeChatPaneDropClaim } from '../src/orca/components/native-chat/attachments/intake/native-chat-pane-file-drop.ts';

// PaneFileDrop.tsx imports stylesheets (through the composer host); ESM has no CSS, so they load as empty modules here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

type Listener = (event: unknown) => void;

/** An element that records its listeners (capture flag kept) and attributes. */
function fakeRoot(name = 'root') {
  const listeners: { type: string; fn: Listener; capture: boolean }[] = [];
  const attrs = new Map<string, string>();
  return {
    name,
    listeners,
    attrs,
    addEventListener(type: string, fn: Listener, capture?: boolean) { listeners.push({ type, fn, capture: !!capture }); },
    removeEventListener(type: string, fn: Listener, capture?: boolean) {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === !!capture);
      if (at >= 0) listeners.splice(at, 1);
    },
    setAttribute(key: string, value: string) { attrs.set(key, value); },
    removeAttribute(key: string) { attrs.delete(key); },
    fire(type: string, event: unknown) { for (const l of listeners.filter((x) => x.type === type)) l.fn(event); },
  };
}

function dragEvent(path: unknown[], init: { types?: string[]; files?: File[]; trusted?: boolean; target?: unknown } = {}) {
  const event = {
    isTrusted: init.trusted ?? true,
    target: init.target ?? null,
    composedPath: () => path,
    dataTransfer: { types: init.types ?? ['Files'], files: init.files ?? [], dropEffect: 'unset' },
    prevented: false,
    defaultPrevented: false,
    stopped: false,
    preventDefault() { event.prevented = true; },
    stopPropagation() { event.stopped = true; },
  };
  return event;
}

const files = (n: number) => Array.from({ length: n }, (_, i) => new File([`x${i}`], `f${i}.txt`, { type: 'text/plain' }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Waits for the thing itself, up to a minute; the check that follows says what is missing. */
const until = async (there: () => boolean) => {
  for (const end = Date.now() + 60_000; !there() && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 2));
};

test('the owner: a trusted drop of files goes to the destination captured at the drop, in order', async () => {
  const root = fakeRoot();
  const got: string[][] = [];
  let destination = 'chat-a';
  const detach = attachOsFileDropOwner(root, {
    sequence: createOsFileDropSequence(),
    captureDestination: () => destination,
    onDrop: async (prepared, context) => {
      await new Promise((resolve) => setTimeout(resolve, prepared.files.length === 1 ? 5 : 0));
      got.push([String(context.destination), ...prepared.files.map((f) => f.name)]);
    },
  });
  assert.equal(root.attrs.get(OS_FILE_DROP_OWNER_ATTRIBUTE), '');
  const first = dragEvent([root], { files: files(1) });
  root.fire('drop', first);
  destination = 'chat-b'; // a later drop's destination does not change the first one's
  root.fire('drop', dragEvent([root], { files: files(2) }));
  assert.ok(first.prevented && first.stopped, 'the owner takes the drop from the page and from Fire\'s form handler');
  await until(() => got.length === 2);
  assert.deepEqual(got, [['chat-a', 'f0.txt'], ['chat-b', 'f0.txt', 'f1.txt']]);
  detach();
  assert.equal(root.attrs.has(OS_FILE_DROP_OWNER_ATTRIBUTE), false);
  assert.equal(root.listeners.length, 0);
});

test('the owner: dragover says copy, or none when the pane refuses; other drags are left alone', () => {
  const root = fakeRoot();
  let accept = true;
  attachOsFileDropOwner(root, { sequence: createOsFileDropSequence(), canAccept: () => accept, onDrop: () => {} });
  const over = dragEvent([root]);
  root.fire('dragover', over);
  assert.equal(over.dataTransfer.dropEffect, 'copy');
  assert.ok(over.prevented);
  accept = false;
  const refused = dragEvent([root]);
  root.fire('dragover', refused);
  assert.equal(refused.dataTransfer.dropEffect, 'none');
  const text = dragEvent([root], { types: ['text/plain'] });
  root.fire('dragover', text);
  assert.equal(text.prevented, false, 'a text drag goes on to Fire\'s text box');
  assert.equal(text.dataTransfer.dropEffect, 'unset');
});

test('the owner: an untrusted drop is swallowed but not delivered; a refusing pane delivers nothing', async () => {
  const root = fakeRoot();
  let delivered = 0;
  let accept = true;
  attachOsFileDropOwner(root, { sequence: createOsFileDropSequence(), canAccept: () => accept, onDrop: () => { delivered += 1; } });
  const scripted = dragEvent([root], { files: files(1), trusted: false });
  root.fire('drop', scripted);
  assert.ok(scripted.prevented && scripted.stopped);
  accept = false;
  root.fire('drop', dragEvent([root], { files: files(1) }));
  await settle();
  assert.equal(delivered, 0);
});

test('the owner: the nearest owner takes the drop', async () => {
  const outer = fakeRoot('outer');
  const inner = fakeRoot('inner');
  const got: string[] = [];
  attachOsFileDropOwner(outer, { sequence: createOsFileDropSequence(), onDrop: () => { got.push('outer'); } });
  attachOsFileDropOwner(inner, { sequence: createOsFileDropSequence(), onDrop: () => { got.push('inner'); } });
  const event = dragEvent([{}, inner, outer], { files: files(1) });
  outer.fire('drop', event); // capture: the outer owner sees it first and leaves it
  inner.fire('drop', event);
  await settle();
  assert.deepEqual(got, ['inner']);
});

test('the owner: 257 files are refused whole, with Orca\'s words', async () => {
  const root = fakeRoot();
  const got: { files: number; failures: unknown[] }[] = [];
  attachOsFileDropOwner(root, { sequence: createOsFileDropSequence(), onDrop: (prepared) => { got.push({ files: prepared.files.length, failures: prepared.failures }); } });
  root.fire('drop', dragEvent([root], { files: files(256) }));
  root.fire('drop', dragEvent([root], { files: files(257) }));
  await settle();
  assert.deepEqual(got.map((g) => g.files), [256, 0]);
  assert.deepEqual(got[1]!.failures, [{ target: 'rejected', reason: 'too-many-paths', pathCount: 257, byteLength: 0 }]);
  assert.equal(nativeFileDropRejectionNotice(got[1]!.failures[0] as never), 'Drop contains too many files. Drop 256 or fewer files at a time.');
});

test('the owner: a drop still queued when the pane goes away is not delivered', async () => {
  const root = fakeRoot();
  let delivered = 0;
  const sequence = createOsFileDropSequence();
  sequence.deliveryTail = new Promise((resolve) => setTimeout(resolve, 5));
  const detach = attachOsFileDropOwner(root, { sequence, onDrop: () => { delivered += 1; } });
  root.fire('drop', dragEvent([root], { files: files(1) }));
  detach();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(delivered, 0);
});

test('file drags: Files counts, Orca\'s in-app drags do not', () => {
  assert.equal(hasNativeFileDragTypes(['Files']), true);
  assert.equal(hasNativeFileDragTypes(['text/plain']), false);
  assert.equal(hasNativeFileDragTypes(['Files', 'text/x-orca-file-path']), false);
  assert.equal(hasOsFileDragTypes(['Files', 'text/x-orca-file-paths']), false);
  assert.equal(hasOsFileDragTypes(['Files', 'application/x-orca-workspace-file-source']), false);
  assert.equal(hasOsFileDragTypes(['text/uri-list', 'Files']), true);
});

test('the page guard: a file drop nobody takes never opens in place of the page', () => {
  const doc = fakeRoot('document');
  const dispose = installOsFileDropCancellationGuard(doc as never);
  assert.equal(installOsFileDropCancellationGuard(doc as never), dispose, 'installed once');
  const dropped = dragEvent([doc]);
  for (const l of doc.listeners.filter((x) => x.type === 'drop')) l.fn(dropped);
  assert.ok(dropped.prevented, 'the browser does not open the file');
  const over = dragEvent([doc]);
  for (const l of doc.listeners.filter((x) => x.type === 'dragover')) l.fn(over);
  assert.ok(over.prevented);
  assert.equal(over.dataTransfer.dropEffect, 'none');
  const text = dragEvent([doc], { types: ['text/plain'] });
  for (const l of doc.listeners.filter((x) => x.type === 'dragover')) l.fn(text);
  assert.equal(text.prevented, false);
  dispose();
  assert.equal(doc.listeners.length, 0);
});

test('the overlay: shown while files are over a pane that takes them, gone when they leave or land', () => {
  const surface = { contains: (node: unknown) => node === child };
  const child = { nodeType: 1 };
  const outside = { nodeType: 1 };
  let claim: NativeChatPaneDropClaim | null = { destinationKey: 'c', disabled: false, captureExternalDrop: () => async () => {} };
  const states: boolean[] = [];
  const handlers = makeNativeChatPaneFileDropHandlers({ getClaim: () => claim, setDragActive: (active) => states.push(active) });
  const ev = (types: string[], relatedTarget: unknown = null, target: unknown = null) =>
    ({ currentTarget: surface, target, relatedTarget, dataTransfer: { types } }) as never;
  handlers.onDragEnterCapture(ev(['Files']));
  handlers.onDragLeaveCapture(ev(['Files'], child)); // moving onto a child of the pane keeps it
  handlers.onDragOverCapture(ev(['Files']));
  handlers.onDragLeaveCapture(ev(['Files'], outside));
  assert.deepEqual(states, [true, true, false]);
  states.length = 0;
  handlers.onDragEnterCapture(ev(['text/plain']));
  assert.deepEqual(states, [], 'a text drag shows nothing');
  claim = null;
  handlers.onDragEnterCapture(ev(['Files']));
  claim = { destinationKey: 'c', disabled: true, captureExternalDrop: () => async () => {} };
  handlers.onDragEnterCapture(ev(['Files']));
  assert.deepEqual(states, [], 'an empty or guarded pane invites no drop');
  claim = { destinationKey: 'c', disabled: false, captureExternalDrop: () => async () => {} };
  const nested = { closest: () => ({ nested: true }) };
  handlers.onDragOverCapture(ev(['Files'], null, nested));
  assert.deepEqual(states, [false], 'over another owner inside the pane, the pane shows nothing');
  handlers.onDropCapture(ev(['Files']));
  assert.deepEqual(states, [false, false]);
});

test("a pane's claim: an unfocused pane is focused first, then the files go to its chat", async () => {
  const { paneDropClaim } = await import('../src/PaneFileDrop.tsx');
  assert.equal(paneDropClaim(null, () => ({ focused: true, onSettled: () => {}, notify: () => {} })), null, 'an empty pane takes no drop');
  const steps: string[] = [];
  const attach = ((chat: string, intake: { name: string; preview: unknown }[]) => {
    steps.push(`attach ${chat} ${intake.map((f) => `${f.name}${f.preview ? '+preview' : ''}`).join(',')}`);
  }) as never;
  let focused = false;
  const host = () => ({ focused, onFocus: () => { steps.push('focus'); focused = true; }, onSettled: () => {}, notify: () => {} });
  const claim = paneDropClaim('claude_b', host, attach)!;
  assert.equal(claim.disabled, false);
  await claim.captureExternalDrop()([new File(['p'], 'shot.png', { type: 'image/png' }), new File(['t'], 'notes.txt')]);
  await claim.captureExternalDrop()([new File(['t'], 'more.txt')]);
  assert.deepEqual(steps, ['focus', 'attach claude_b shot.png+preview,notes.txt', 'attach claude_b more.txt']);
});
