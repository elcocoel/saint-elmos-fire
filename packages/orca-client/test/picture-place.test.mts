import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyPlace, withoutPlace } from '../src/picture-place.ts';
import { uploadAgentSessionAttachment } from '../src/orca/web-agent-session-attachment-upload.ts';

// A picture's notes: who made the camera, and the place (52° N). `little`: the byte order, both are in use.
const LATITUDE = [52, 1, 22, 1, 23, 1];
function picture(little: boolean, place = true): Uint8Array {
  const notes = new Uint8Array(100); const view = new DataView(notes.buffer);
  notes.set(little ? [0x49, 0x49, 42, 0] : [0x4d, 0x4d, 0, 42]);
  const line = (at: number, tag: number, kind: number, count: number, value: number) => {
    view.setUint16(at, tag, little); view.setUint16(at + 2, kind, little); view.setUint32(at + 4, count, little); view.setUint32(at + 8, value, little);
  };
  view.setUint32(4, 8, little); view.setUint16(8, place ? 2 : 1, little);
  line(10, 0x10f, 2, 4, 0x41424300); if (place) line(22, 0x8825, 4, 1, 40);
  view.setUint16(40, 1, little); line(42, 2, 5, 3, 60);
  if (place) LATITUDE.forEach((part, i) => view.setUint32(60 + i * 4, part, little));
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 108, 0x45, 0x78, 0x69, 0x66, 0, 0, ...notes, 0xff, 0xda, 1, 2, 3, 0xff, 0xd9]);
}
const agent = (value: string) => Object.defineProperty(globalThis, 'navigator', { value: { userAgent: value, platform: '' }, configurable: true });

for (const little of [true, false]) {
  test(`the place goes and all else stays, ${little ? 'little' : 'big'} end first`, () => {
    const before = picture(little); const after = before.slice();
    assert.equal(emptyPlace(after), true);
    assert.equal(after.length, before.length);
    const notes = 12;
    assert.ok(after.subarray(notes + 40, notes + 84).every((byte) => byte === 0), 'the place is empty');
    assert.deepEqual(after.subarray(0, notes + 40), before.subarray(0, notes + 40));
    assert.deepEqual(after.subarray(notes + 84), before.subarray(notes + 84));
    assert.equal(emptyPlace(after), false, 'nothing is left to take out');
  });
}

test('broken notes change nothing and never throw', () => {
  for (let end = 0; end < 112; end++) assert.doesNotThrow(() => emptyPlace(picture(true).slice(0, end)));
  assert.equal(emptyPlace(picture(true, false)), false);
});

async function sent(file: Blob, name: string): Promise<Uint8Array> {
  const parts: string[] = [];
  await uploadAgentSessionAttachment('chat', file, name, { fetchImpl: (async (url: string, init: RequestInit) => {
    if (url.endsWith('/append')) parts.push(atob(JSON.parse(String(init.body)).contentBase64));
    return new Response(JSON.stringify({ ok: true, uploadId: 'u', path: '/p', name, byteLength: file.size }));
  }) as typeof fetch });
  return Uint8Array.from(parts.join(''), (letter) => letter.charCodeAt(0));
}

test('a picture sent from the phone says nothing of where it was taken; a computer sends the file as it is', async () => {
  const before = picture(false); const file = new Blob([before], { type: 'image/jpeg' });
  agent('Mozilla/5.0 (iPhone) FirePhone/1 FireBuild/45');
  const phone = await sent(file, 'a.jpeg');
  assert.notDeepEqual(phone, before);
  assert.equal(emptyPlace(phone), false);
  agent('Mozilla/5.0 (Macintosh)');
  assert.deepEqual(await sent(file, 'a.jpeg'), before);
});

test('what is not a picture is never opened', async () => {
  const file = new Blob([picture(true)], { type: 'application/pdf' });
  assert.equal(await withoutPlace(file, 'a.pdf', true), file);
});
