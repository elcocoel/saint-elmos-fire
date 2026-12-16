// The playback line finds each spoken sentence in the drawn reply by its letters and digits:
// markdown's marks, list bullets, code ticks and link targets aren't words on the page. The DOM half of the finding
// (sentenceRanges) is checked in Chrome.
import assert from 'node:assert/strict';
import test from 'node:test';

import { spokenLetters } from '../src/speech-line/sentence-ranges.ts';

test('only letters and digits, lower case', () => {
  assert.equal(spokenLetters('**Done.** Nothing changes for a normal build: 40 seconds.'), 'donenothingchangesforanormalbuild40seconds');
});

test('list marks and code ticks are not words', () => {
  assert.equal(spokenLetters('- `npm run build` builds the app;'), 'npmrunbuildbuildstheapp');
});

test("a list item's number is the list's marker, not words on the page", () => {
  // The page draws an ordered list's numbers as markers (every numbered item's first sentence lit nothing).
  assert.equal(spokenLetters('1. The build is back.'), 'thebuildisback');
  assert.equal(spokenLetters('3) A paren-numbered item.'), 'aparennumbereditem');
  assert.equal(spokenLetters('7. A list that starts at seven.'), 'alistthatstartsatseven');
  assert.equal(spokenLetters('12. **Bold** lead.'), 'boldlead');
  // Nested: under another numbered item, or under a bullet.
  assert.equal(spokenLetters('   2. Nested under another item.'), 'nestedunderanotheritem');
  assert.equal(spokenLetters('- 1. A number inside a bullet.'), 'anumberinsideabullet');
});

test('a number that is part of the sentence stays', () => {
  assert.equal(spokenLetters('2.14 tokens/s against 0.12.'), '214tokenssagainst012');
  assert.equal(spokenLetters('3 builds passed.'), '3buildspassed');
  assert.equal(spokenLetters('1. 3 builds passed.'), '3buildspassed');
  assert.equal(spokenLetters('Version 1.4.301 is out.'), 'version14301isout');
  assert.equal(spokenLetters('10 reasons, 2. Not a list.'), '10reasons2notalist');
});

test("a task's box is a checkbox on the page, not words", () => {
  assert.equal(spokenLetters('- [x] Ship the fix.'), 'shipthefix');
  assert.equal(spokenLetters('- [ ] Write the brief.'), 'writethebrief');
  assert.equal(spokenLetters('1. [X] Done.'), 'done');
  assert.equal(spokenLetters('A [x] in a sentence stays.'), 'axinasentencestays');
});

test("a link's target and an image are not on the page", () => {
  assert.equal(spokenLetters('See [the readme](https://example.com/readme.md) first.'), 'seethereadmefirst');
  assert.equal(spokenLetters('Here ![a chart](chart.png) it is.'), 'hereitis');
});

test('a web picture is a link on the page, so its words are looked for', () => {
  assert.equal(spokenLetters('Here ![a chart](https://example.com/c.png) it is.'), 'hereachartitis');
  assert.equal(spokenLetters('Here ![](https://example.com/c.png "The title") it is.'), 'herethetitleitis');
  assert.equal(spokenLetters('Here [![](https://example.com/c.png)](https://example.org) it is.'), 'hereexamplecomitis');
});

test('other scripts keep their letters', () => {
  assert.equal(spokenLetters('Café, Ärger und 東京.'), 'caféärgerund東京');
});
