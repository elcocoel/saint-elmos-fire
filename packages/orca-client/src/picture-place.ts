// Where a picture was taken stays on the phone. The app's own message box takes it out before the page has the file
// (apps/ios, PicturePlace.swift); the page's file fields hand over the picture as the phone keeps it, so here it goes out
// of the bytes that are sent. The place's notes are emptied where they stand: the picture and its other notes keep every
// byte and their length. On a computer a file is sent as it is.
import { fireApp } from '@elmo/ui/client-platform';

const PICTURE = /\.(jpe?g|hei[cf]|avif|webp|tiff?|dng)$/i;
const HEAD = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif", as a JPEG and a HEIC both name their notes
const PLACE = 0x8825;
const WIDTH = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];

export async function withoutPlace(file: Blob, name: string, onPhone = !!fireApp()): Promise<Blob> {
  if (!onPhone || !(file.type.startsWith('image/') || PICTURE.test(name))) return file;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return emptyPlace(bytes) ? new Blob([bytes], { type: file.type }) : file;
}

/** Empties every place in the picture's notes. Returns whether there was one. */
export function emptyPlace(bytes: Uint8Array): boolean {
  let found = false;
  if (isNotes(bytes, 0)) found = emptyIn(bytes, 0); // a TIFF is notes from its first byte
  for (let at = bytes.indexOf(HEAD[0]); at >= 0; at = bytes.indexOf(HEAD[0], at + 1)) {
    if (HEAD.every((byte, i) => bytes[at + i] === byte) && isNotes(bytes, at + HEAD.length)) found = emptyIn(bytes, at + HEAD.length) || found;
  }
  return found;
}

function isNotes(bytes: Uint8Array, at: number): boolean {
  const [a, b, c, d] = bytes.subarray(at, at + 4);
  return a === 0x49 && b === 0x49 && c === 42 && d === 0 || a === 0x4d && b === 0x4d && c === 0 && d === 42;
}

function emptyIn(bytes: Uint8Array, start: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.byteLength - start);
  const little = bytes[start] === 0x49;
  const holds = (at: number, size: number) => at >= 0 && at + size <= view.byteLength;
  const lines = (list: number) => (holds(list, 2) && holds(list + 2, view.getUint16(list, little) * 12) ? view.getUint16(list, little) : 0);
  if (!holds(4, 4)) return false;
  const first = view.getUint32(4, little);
  for (let i = 0; i < lines(first); i++) {
    const line = first + 2 + i * 12;
    if (view.getUint16(line, little) !== PLACE) continue;
    const place = view.getUint32(line + 8, little);
    const count = lines(place);
    if (!count) return false;
    for (let j = 0; j < count; j++) {
      const note = place + 2 + j * 12;
      const size = (WIDTH[view.getUint16(note + 2, little)] ?? 0) * view.getUint32(note + 4, little);
      const value = view.getUint32(note + 8, little);
      if (size > 4 && holds(value, size)) bytes.fill(0, start + value, start + value + size);
    }
    bytes.fill(0, start + place, start + place + 2 + count * 12);
    return true;
  }
  return false;
}
