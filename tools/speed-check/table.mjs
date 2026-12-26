// The result of a walk as text, for the log and the run's own page: `node table.mjs <results.json> <name>`. Also when
// the walk ended early or wrote nothing.
import fs from 'node:fs';

const [file, name] = process.argv.slice(2);
let r = null;
try { r = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nothing was measured */ }
const cell = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().replace(/[&<>|`[\]*_\\@]/g, (c) => `&#${c.charCodeAt(0)};`);
const s = (value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(value < 10 ? 2 : 1) : '–');
const middle = (list) => { const l = [...list].sort((a, b) => a - b), at = l.length / 2; return l.length ? (l[Math.floor(at)] + l[Math.ceil(at) - 1]) / 2 : null; };
const line = (...cells) => console.log(`| ${cells.join(' | ')} |`);
const head = (...cells) => { line(...cells); line(...cells.map(() => '---')); };

console.log(`## Fire's speed: ${cell(name)}\n`);
if (!r) {
  console.log('**Nothing was measured:** the walk ended before it wrote anything. The log of its step says where.');
  process.exit(0);
}
const on = `${cell(r.machine ?? 'unknown machine')}, no graphics card`;
console.log(`**${cell(r.system)}. ${on}.** Public Fire ${cell(process.env.FIRE_RELEASE)}, installed from ${cell(process.env.FIRE_FILE)}.\n`);
if (r.notes.length) console.log(`**Faults**\n\n${r.notes.map((n) => `- ${cell(n)}`).join('\n')}\n`);
if (r.ended !== 'by itself') console.log(`**The walk ended ${cell(r.ended ?? 'without a word')}; the numbers below are what it had.**\n`);

if (r.series.length) {
  console.log('### Speaking to Fire\n\nSeconds from the end of the recorded speech. The first turn is not in the middle or the worst.\n');
  head('Voice', 'Sentence', 'To', 'First turn', 'Middle', 'Worst', 'Turns counted', 'Measured on');
  for (const row of r.series) for (const [to, key] of [['the words', 'words'], ['the first sound of the answer', 'sound']]) {
    const counted = row.turns.slice(1), got = counted.map((t) => t[key]).filter((v) => typeof v === 'number');
    line(row.voice, `${s(row.speech)} s`, to, s(row.turns[0]?.[key]), `**${s(middle(got))}**`, `**${s(got.length ? Math.max(...got) : null)}**`,
      got.length === counted.length ? got.length : `${got.length} of ${counted.length}, the others gave none`, on);
  }
  console.log();
}

if (r.launches.length) {
  console.log('### Opening Fire\n\nSeconds from starting the program until its window can be used.\n');
  head('Launch', 'Until', 'Seconds', 'Until it listened, once the wheel was pressed', 'Version', 'Measured on');
  for (const l of r.launches) line(cell(l.label), l.to === 'setup' ? 'the setup page' : l.to === 'chat' ? 'the last chat, ready for typing' : 'never', `**${s(l.seconds)}**`, s(l.listening), cell(l.version?.slice(0, 8)), on);
  console.log('\nWhat the first window said, and after how many seconds:\n');
  for (const l of r.launches) console.log(`- ${cell(l.label)}: ${l.steps.map((x) => `${cell(x.line)} (${s(x.after)})`).join(', ')}`);
  console.log();
}
for (const i of r.installs) console.log(`${i.voice}, downloaded and set up: ${s(i.seconds)} s, ${cell(i.end)}.\n`);

for (const row of r.series) {
  console.log(`### Every turn: ${row.voice}, the ${s(row.speech)} s sentence\n\nMeasured on ${on}. Seconds from the end of the speech, but for the last three: how long that part took.\n`);
  head('Turn', 'Words', 'Model asked', 'First sound', 'Hearing', 'Made-up model', 'Making the sound', 'Note');
  row.turns.forEach((t, i) => line(i || 'first', s(t.words), s(t.asked), s(t.sound), s(t.hearing), s(t.model), s(t.speaking), cell(t.note.join('; '))));
  console.log(`\nHeard: ${[...new Set(row.turns.map((t) => t.text))].map((t) => `“${cell(t)}”`).join(', ')}\n`);
}

console.log(`### What these numbers are

- The machine has no graphics card, so its processors also draw Fire's window (its page says: ${cell(r.drawing ?? 'nothing')}). It is a virtual machine on shared hardware: the same walk can differ from run to run.
- “Words” is the frame that shows the settled words. It holds the wait in which Fire makes sure the turn is over.
- “First sound” is when the first audible sample is due on the page's own sound clock. The machine has no speakers and no microphone: loudspeakers, a headset or a room would add their own delay.
- The answer comes from a made-up model on the same machine and is always “Heard you.”; its own time is the column “Made-up model”. A real model adds its thinking, and a longer first sentence takes longer to make.`);
