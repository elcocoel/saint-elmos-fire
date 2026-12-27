// One card asks the user, whatever asks: its markup stands in one file, its type in one scale, and its words come from the
// engine (engine/saint_elmo_kit/approval_words.py), so a new app can't bring its own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const files = (...where: string[]) => execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...where], { cwd: root, encoding: 'utf8' })
  .split('\n').filter((path) => /\/src\/.*\.tsx?$/.test(path) && !path.includes('/lift/') && !path.includes('/generated/'));
const PARTS = 'packages/transcript/src/orca/components/native-chat/prompts/RequestCard.tsx';
const CSS = read('packages/transcript/src/orca/native-chat-notices.css');
const PHONE = ':root[data-phone]';

test('only the shared parts write the card', () => {
  const own = files('packages', 'apps').filter((path) => path !== PARTS && /className=[^>]*["'` ]fm-(?:approval|question)-(?!card["'` ])/.test(read(path)));
  assert.deepEqual(own, [], `draw it with the parts in ${PARTS}`);
  assert.ok(files('packages', 'apps').includes(PARTS));
});

test('the page has no words of its own for a yes, a no or a page', () => {
  const buttons = /['">]\s*(Accept|Approve|Decline|Reject|Allow once|Accept for session|Sign-in requested|Open sign-in page)\s*['"<]/;
  for (const path of [PARTS, PARTS.replace('RequestCard', 'OrcaApprovalCard'), PARTS.replace('RequestCard', 'OrcaQuestionCard'), 'packages/composer-voice/src/WorkerApprovals.tsx']) {
    assert.doesNotMatch(read(path).replace(/^\s*\/\/.*$/gm, ''), buttons, path);
  }
});

/** The type token (`font`, `font-size`) a selector is given; the last rule that names it wins. */
function type(selector: string, phone: boolean): string | undefined {
  let found: string | undefined;
  for (const [, where, body] of CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const names = where!.split(',').map((name) => name.trim());
    const phones = where!.includes(PHONE);
    if (phones !== phone || !(phones ? new RegExp(`${selector.replaceAll('.', '\\.')}(?![\\w -])`).test(where!.trim()) : names.includes(selector))) continue;
    found = body!.match(/(?:^|[\s;])font(?:-size)?:\s*([^;]+)/)?.[1] ?? found;
  }
  return found;
}

test('one type scale: the title a step above its text, on the desktop and on the phone', () => {
  assert.equal(type('.fm-approval-title', false), 'var(--type-section)');
  for (const part of ['.fm-approval-fact', '.fm-approval-note']) assert.equal(type(part, false), 'var(--type-item-secondary)', part);
  for (const part of ['.fm-approval-button', '.fm-approval-words']) assert.equal(type(part, false), 'var(--type-item)', part);
  assert.equal(type('.fm-approval-title', true), 'var(--font-size-2xl)');
  for (const part of ['.fm-approval-text', '.fm-approval-words', '.fm-question-option', '.fm-question-field']) {
    assert.equal(type(part, true), 'var(--font-size-lg)', `${part}: a phone's field is 16, and what stands beside it the same`);
  }
  for (const part of ['.fm-approval-button', '.fm-approval-fact', '.fm-approval-note', '.fm-approval-detail', '.fm-worker-approval-worker']) assert.equal(type(part, true), 'var(--font-size-base)', part);
  const tokens = read('packages/tokens/src/tokens.generated.css');
  assert.match(tokens, /--font-size-lg: 1rem;/, 'under 16 an iPhone zooms the window into the field');
});

test('long contents scroll between the question and the answers, in one place', () => {
  const rules = [...CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, where, body]) => [where!.trim(), body!] as const);
  const card = rules.filter(([where]) => /\.fm-(?:approval|question)-/.test(where));
  assert.match(card.find(([where]) => where.includes('.fm-transcript-viewport .fm-approval-card'))?.[1] ?? '', /max-height: .*100cqh/, 'never more than the chat shows');
  assert.match(card.find(([where]) => where === '.fm-approval-content')?.[1] ?? '', /flex: 0 1 auto;\s*overflow: auto;/);
  // The card itself is the last resort; the app's own words and the user's line are the only others with a height of their own.
  const scrolls = card.filter(([, body]) => /overflow(?:-y)?: auto/.test(body)).map(([where]) => where.replace(/\s+/g, ' '));
  assert.deepEqual(scrolls.sort(), ['.fm-approval-card', '.fm-approval-content', '.fm-approval-intro', '.fm-approval-title',
    '.fm-approval-words::after, .fm-approval-words textarea'].sort());
  // Every answer goes to the part that stays in view.
  for (const path of files('packages', 'apps').filter((path) => /<(?:Transcript)?RequestCard\b/.test(read(path)) && path !== PARTS)) {
    const inside = read(path).match(/<(?:Transcript)?RequestCard\b[\s\S]*?answers=\{<>[\s\S]*?<\/>\}([\s\S]*?)<\/(?:Transcript)?RequestCard>/)?.[1];
    assert.ok(inside !== undefined, `${path}: its answers`);
    assert.doesNotMatch(inside, /<RequestActions/, path);
  }
});
