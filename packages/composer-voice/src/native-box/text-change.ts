// fire: a change to a message's text, small enough to cross another one on its way.
//
// Fire for iPhone's own message box and the page each hold the message's words (words-link.ts). A change says what it
// does from the first character to the last: a positive number keeps that many characters, a negative one takes them
// away, a string puts words in. Characters are UTF-16 units, as a text field and Swift's NSString count them.
// The app has the same file in Swift (apps/ios/Sources/TextChange.swift); one table of cases holds both
// (text-change.cases.json).

export type TextChange = (number | string)[];

/** Adds one step, joined to a like one before it. Words put in stand before characters taken away at the same place. */
function add(change: TextChange, step: number | string): void {
  if (step === 0 || step === '') return;
  const at = change.length - 1;
  const last = change[at];
  if (typeof step === 'string') {
    if (typeof last === 'string') change[at] = last + step;
    else if (typeof last === 'number' && last < 0) {
      const before = change[at - 1];
      if (typeof before === 'string') change[at - 1] = before + step;
      else change.splice(at, 0, step);
    } else change.push(step);
  } else if (typeof last === 'number' && last > 0 === step > 0) change[at] = last + step;
  else change.push(step);
}

/** How long a text it changes is. */
export const lengthBefore = (change: TextChange): number =>
  change.reduce<number>((sum, step) => sum + (typeof step === 'number' ? Math.abs(step) : 0), 0);

export const changesNothing = (change: TextChange): boolean => change.every((step) => typeof step === 'number' && step > 0);

export function applyChange(text: string, change: TextChange): string {
  if (lengthBefore(change) !== text.length) throw new Error('a change for another text');
  let out = '';
  let at = 0;
  for (const step of change) {
    if (typeof step === 'string') out += step;
    else if (step > 0) { out += text.slice(at, at + step); at += step; } else at -= step;
  }
  return out;
}

const high = (unit: number) => unit >= 0xd800 && unit < 0xdc00;
const low = (unit: number) => unit >= 0xdc00 && unit < 0xe000;

/** What made `after` of `before`, as one place. `caret`: where typing ended in `after`, which says which of two equal
 *  letters was typed. Never between the two halves of one character. */
export function changeBetween(before: string, after: string, caret = after.length): TextChange {
  if (before === after) return before ? [before.length] : [];
  const most = Math.min(before.length, after.length);
  let end = 0;
  const endMost = Math.min(most, Math.max(0, after.length - caret));
  while (end < endMost && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  let start = 0;
  while (start < most - end && before[start] === after[start]) start++;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  if (start > 0 && high(before.charCodeAt(start - 1))) start--;
  if (end > 0 && low(before.charCodeAt(before.length - end))) end--;
  const change: TextChange = [];
  add(change, start);
  add(change, after.slice(start, after.length - end));
  add(change, -(before.length - start - end));
  add(change, end);
  return change;
}

/** Two changes of the same text, each made to follow the other: text·a·b′ is text·b·a′. At one place `a`'s words come first. */
export function cross(a: TextChange, b: TextChange): [TextChange, TextChange] {
  if (lengthBefore(a) !== lengthBefore(b)) throw new Error('two changes of different texts');
  const a2: TextChange = [];
  const b2: TextChange = [];
  let i = 0, j = 0;
  let x = a[i++], y = b[j++];
  while (x !== undefined || y !== undefined) {
    if (typeof x === 'string') { add(a2, x); add(b2, x.length); x = a[i++]; continue; }
    if (typeof y === 'string') { add(a2, y.length); add(b2, y); y = b[j++]; continue; }
    const some = Math.min(Math.abs(x!), Math.abs(y!));
    if (x! > 0 && y! > 0) { add(a2, some); add(b2, some); } else if (x! < 0 && y! > 0) add(a2, -some);
    else if (x! > 0 && y! < 0) add(b2, -some);
    x = x! > 0 ? x! - some : x! + some;
    y = y! > 0 ? y! - some : y! + some;
    if (x === 0) x = a[i++];
    if (y === 0) y = b[j++];
  }
  return [a2, b2];
}

/** Where a place in the text is after a change. Words put in at the place itself go after it, unless `pushed`. */
export function movePlace(place: number, change: TextChange, pushed = false): number {
  let at = 0;
  let moved = place;
  for (const step of change) {
    if (at > place) break;
    if (typeof step === 'string') { if (at < place || pushed) moved += step.length; }
    else if (step > 0) at += step;
    else { moved -= Math.min(place - at, -step); at -= step; }
  }
  return moved;
}

/** Where a caret or a selection of the user's goes when dictated words are written anew: at their end it goes on with
 *  them, before them or in them it stays. */
export function caretThrough(caret: [number, number], change: TextChange): [number, number] {
  const through = (place: number) => {
    let at = 0, last = 0; // how far the change reaches into the text as it was
    for (const step of change) {
      if (typeof step === 'number') at += Math.abs(step);
      if (typeof step === 'string' || step < 0) last = at;
    }
    return movePlace(place, change, place >= last);
  };
  return [through(caret[0]), through(caret[1])];
}
