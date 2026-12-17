// The words of one message, changed at both ends of the bridge at once (src/native-box). The cases the Swift side is
// held to are written here: `node` this file's neighbour text-change.cases.json is what it must also answer
// (WRITE_CASES=1 writes it anew; a change to it is a change to both).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { applyChange, changeBetween, cross, movePlace, type TextChange } from '../src/native-box/text-change';
import { WordsLink, type WordsNews } from '../src/native-box/words-link';

function dice(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PIECES = ['a', 'b', ' ', 'the hall ', '\n', '🪔', 'é', '日本', 'lamp', '.'];
function edited(text: string, roll: () => number): string {
  const units = [...text];
  const from = Math.floor(roll() * (units.length + 1));
  const gone = roll() < 0.4 ? Math.floor(roll() * Math.min(6, units.length - from + 1)) : 0;
  const put = roll() < 0.8 ? PIECES[Math.floor(roll() * PIECES.length)]! : '';
  return units.slice(0, from).join('') + put + units.slice(from + gone).join('');
}

test('a change says what made one text of another, and where the typing was', () => {
  assert.deepEqual(changeBetween('', 'a'), ['a']);
  assert.deepEqual(changeBetween('abc', 'abc'), [3]);
  assert.deepEqual(changeBetween('aa', 'aaa', 1), ['a', 2]);
  assert.deepEqual(changeBetween('aa', 'aaa', 3), [2, 'a']);
  assert.deepEqual(changeBetween('turn it on', 'turn it off'), [9, 'ff', -1]);
  assert.deepEqual(changeBetween('🪔', '🪕'), ['🪕', -2], 'a character is never cut in half');
});

test('two changes that cross end in the same text, whichever comes first', () => {
  const roll = dice(7);
  for (let i = 0; i < 20_000; i++) {
    let text = '';
    for (let k = 0; k < 5; k++) text = edited(text, roll);
    const a = changeBetween(text, edited(text, roll)), b = changeBetween(text, edited(text, roll));
    const [a2, b2] = cross(a, b);
    assert.equal(applyChange(applyChange(text, a), b2), applyChange(applyChange(text, b), a2));
  }
});

test('a place keeps its letters', () => {
  assert.equal(movePlace(5, ['well, ', 5]), 11);
  assert.equal(movePlace(5, [5, ' world']), 5);
  assert.equal(movePlace(5, [5, ' world'], true), 11);
  assert.equal(movePlace(4, [1, -5, 2]), 1);
});

test('the same cases answer the same in Swift', () => {
  const file = new URL('./text-change.cases.json', import.meta.url);
  const roll = dice(99);
  const cases = Array.from({ length: 400 }, () => {
    let text = '';
    for (let k = 0; k < 4; k++) text = edited(text, roll);
    const left = edited(text, roll), right = edited(text, roll);
    const caret = Math.floor(roll() * (left.length + 1));
    const a = changeBetween(text, left, caret), b = changeBetween(text, right);
    const [a2, b2] = cross(a, b);
    const place = Math.floor(roll() * (text.length + 1));
    return { text, left, right, caret, a, b, a2, b2, both: applyChange(left, b2), place, moved: movePlace(place, a) };
  });
  const written = `${JSON.stringify(cases)}\n`;
  if (process.env.WRITE_CASES) writeFileSync(file, written);
  assert.equal(readFileSync(file, 'utf8'), written);
});

test('both ends hold the same words after any run of typing, dictation, erasing and late news', () => {
  for (let run = 0; run < 1500; run++) {
    const roll = dice(run + 1);
    const page = new WordsLink('', true), app = new WordsLink('', false);
    const toApp: WordsNews[] = [], toPage: WordsNews[] = [];
    let typed = 0, said = 0;
    let typedLeft = '', saidLeft = '';
    for (let step = 0; step < 60; step++) {
      const way = roll();
      if (way < 0.35) {
        // the app's own letters only ever add, so each must come out once
        const letter = String.fromCharCode(0x100 + typed++);
        typedLeft += letter;
        const at = Math.floor(roll() * (app.text.length + 1));
        toPage.push(app.made(changeBetween(app.text, app.text.slice(0, at) + letter + app.text.slice(at), at + 1)));
      } else if (way < 0.65) {
        const letter = String.fromCharCode(0x1000 + said++);
        saidLeft += letter;
        toApp.push(page.made(changeBetween(page.text, page.text + letter)));
      } else if (way < 0.82) { const news = toApp.shift(); if (news) app.heard(news); }
      else { const news = toPage.shift(); if (news) { page.heard(news); if (roll() < 0.3) toApp.push(page.seen); } }
    }
    while (toApp.length || toPage.length) { const a = toApp.shift(); if (a) app.heard(a); const p = toPage.shift(); if (p) page.heard(p); }
    assert.equal(app.text, page.text);
    assert.deepEqual([...app.text].sort(), [...(typedLeft + saidLeft)].sort(), 'no letter lost, none doubled');
    app.heard(page.seen);
    assert.ok(app.settled);
  }
  for (let run = 0; run < 1500; run++) { // any change at all, erasing included
    const roll = dice(run + 5000);
    const page = new WordsLink('', true), app = new WordsLink('', false);
    const toApp: WordsNews[] = [], toPage: WordsNews[] = [];
    for (let step = 0; step < 60; step++) {
      const way = roll();
      if (way < 0.3) toPage.push(app.made(changeBetween(app.text, edited(app.text, roll))));
      else if (way < 0.6) toApp.push(page.made(changeBetween(page.text, edited(page.text, roll))));
      else if (way < 0.8) { const news = toApp.shift(); if (news) app.heard(news); }
      else { const news = toPage.shift(); if (news) page.heard(news); }
    }
    while (toApp.length || toPage.length) { const a = toApp.shift(); if (a) app.heard(a); const p = toPage.shift(); if (p) page.heard(p); }
    assert.equal(app.text, page.text);
  }
});

test('news out of order, or for another text, is refused and not guessed at', () => {
  const link = new WordsLink('abc', true);
  assert.throws(() => link.heard({ n: 1, seen: 0, change: ['x', 3] }));
  assert.throws(() => link.heard({ n: 0, seen: 0, change: ['x', 9] }));
  assert.equal(link.text, 'abc');
  const sound: TextChange = ['x', 3];
  link.heard({ n: 0, seen: 0, change: sound });
  assert.equal(link.text, 'xabc');
});
