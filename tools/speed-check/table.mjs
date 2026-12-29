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
console.log(`**${cell(r.system)}. ${on}.** ${cell(r.name)}, installed from ${cell(r.file)}.\n`);
if (r.notes.length) console.log(`**Faults**\n\n${r.notes.map((n) => `- ${cell(n)}`).join('\n')}\n`);
if (r.ended !== 'by itself') console.log(`**The walk ended ${cell(r.ended ?? 'without a word')}; the numbers below are what it had.**\n`);

if (r.voices) {
  const v = r.voices, c = v.chip ?? {}, most = (l) => (l?.length ? Math.max(...l) : null), per = (row) => middle(row.seconds.map((x, i) => x / row.made[i]).filter(Number.isFinite));
  const list = (l) => cell((l ?? []).join(', ') || 'nothing');
  console.log('### Every listener and voice by itself\n\nFire closed; its own workers, asked by its own code (voices.py). Seconds for one sentence heard, or until the first sound of one phrase (Fire makes a phrase whole before it plays it). “Per second” is seconds of work for one second of speech heard or sound made.\n');
  console.log(`The chip: ${cell(c.name)}, ${c.processors} processors on ${c.cores?.length} cores, ${c.memory} GB. It has: ${list(c.has)}. Fire's own programs see: ${list(c.fire_sees)}. Fire picks ${cell(c.library)} and ${c.hearing_threads} threads for a listener.\n`);
  if (v.notes?.length) console.log(`**Faults**\n\n${v.notes.map((n) => `- ${cell(n)}`).join('\n')}\n`);
  const how = (row) => cell([row.speaking && `with ${row.speaking}`, row.held && `held to ${row.held}`, row.chosen && `${row.chosen} threads${row.ours ? ', Fire\'s choice' : ', set here'}`, row.told && `the library ${row.told}`, row.power && `${row.power}, ${row.round}${row.taken ? '' : ' (Windows refused)'}`].filter(Boolean).join('; '));
  head('What', 'Says or hears', 'Beside it', 'How', 'Seconds', 'Worst', 'Per second', 'Processors held', 'Threads at work', 'First', 'Turns', 'Started in');
  for (const row of v.rows) line(row.box, `${row.what}, ${s(middle(row.made))} s`, row.beside, how(row), `**${s(middle(row.seconds))}**`, s(most(row.seconds)), s(per(row)), s(middle(row.processors)), row.threads == null ? '' : `${row.threads} (some: ${row.some}; had ${row.had}, at rest ${row.rest})`, s(row.first), row.seconds.length, s(row.load));
  console.log('\nWhat came back (listeners: the words):\n');
  for (const words of new Set(v.rows.filter((row) => row.kind === 'listener').map((row) => `${row.box}, ${row.what}: ${row.heard}`))) console.log(`- ${cell(words)}`);
  console.log('\nAfter a phrase was ready, the voice still worked until (seconds), and used (seconds of a processor):\n');
  for (const e of v.ends) console.log(`- ${e.box}, ${e.what}: ${e.after.map((x) => `${x.until} (${x.processor_seconds})`).join(', ')}`);
  console.log('\nThe code that ran, by looking at the running threads many times (paths.py); shares of the looks:\n');
  head('What', 'Kinds of instruction', 'Libraries', 'Seen most');
  const shares = (o) => cell(Object.entries(o ?? {}).map(([k, x]) => `${k} ${Math.round(x * 100)}%`).join(', '));
  for (const [what, x] of Object.entries(v.code ?? {})) line(cell(what), shares(x.kinds), shares(x.libraries), shares(x.instructions));
  console.log('\n### The small models under every conversation\n\nMilliseconds for one piece of work: a second of listening, one look at the end of a turn, one check of a voice, one voice learned from 12 seconds.\n');
  head('What', 'Beside it', 'Middle', 'Worst', 'Processors held', 'Threads at work', 'Works on after, for', 'Processor used then');
  for (const x of v.small ?? []) { const of = (key) => x.rows.map((y) => y[key] * 1000); line(cell(x.which), cell(x.beside), `**${s(middle(of('seconds')))}**`, s(most(of('seconds'))), s(middle(x.rows.map((y) => y.processors))), `${x.threads} of ${x.had}`, s(middle(of('until'))), s(middle(of('after')))); }
  console.log(`\nWhat the libraries say:\n\n${Object.entries(v.says).map(([k, x]) => `- ${cell(k)}: ${cell(JSON.stringify(x))}`).join('\n')}\n`);
}

if (r.series.length) {
  console.log('### Until the words are there\n\nSeconds, the middle of the counted turns and the worst. “Hearing” is what Fire\'s log says the listener took; “words” is from the last sound of the speech until they are on the screen. Idle: nothing runs beside Fire. Busy: one other program keeps one processor for itself, as Codex does while Fire has it read a long history.\n');
  head('Fire', 'Sentence', 'Beside it', 'Hearing', 'Worst', 'Words', 'Worst', 'Turns', 'Heard', 'Measured on');
  for (const row of [...r.series].sort((a, b) => (a.sentence < b.sentence) - (a.sentence > b.sentence) || (a.load < b.load) - (a.load > b.load))) {
    const counted = row.turns.slice(1), of = (key) => counted.map((t) => t[key]).filter((v) => Number.isFinite(v)), worst = (l) => s(l.length ? Math.max(...l) : null);
    line(cell(row.voice), `${s(row.speech)} s`, row.load, `**${s(middle(of('hearing')))}**`, worst(of('hearing')), `**${s(middle(of('words')))}**`, worst(of('words')),
      `${of('words').length} of ${counted.length}`, [...new Set(row.turns.map((t) => t.text))].map((t) => `“${cell(t)}”`).join(', '), on);
  }
  console.log();
}

if (r.clips?.length) {
  console.log('### The clips the listener was given, heard again by both libraries\n');
  head('Said to', 'Beside it', 'Took', 'Clip', 'First sound at', 'Public hears', 'Repaired hears');
  for (const row of r.clips) for (const c of row.clips) if (typeof c === 'object') line(cell(row.label), c.load, s(c.took), s(c.long), s(c.lead), cell(c.public), cell(c.repaired));
  console.log();
}

if (r.alone?.length) {
  console.log('### The listener by itself\n\nSeconds for one sentence (short 1.4, long 11.7), three times, with Fire closed. “Busy” is how many other programs keep a processor each.\n');
  head('Library', 'Sentence', 'Threads', 'Busy', 'Seconds', 'Heard', 'Measured on');
  for (const a of r.alone) line(cell(a.library), a.sentence, a.threads, a.busy, `**${a.seconds.map(s).join(', ') || '–'}**`, cell(a.words ?? a.note), on);
  console.log();
}
for (const [name, library] of Object.entries(r.library ?? {})) console.log(`${cell(name)} ran ${cell(library)}.\n`);

if (r.series.length) {
  console.log('### Speaking to Fire\n\nSeconds from the end of the recorded speech. The first turn is not in the middle or the worst.\n');
  head('Voice', 'Beside it', 'Sentence', 'To', 'First turn', 'Middle', 'Worst', 'Turns counted', 'Measured on');
  for (const row of r.series) for (const [to, key] of [['the words', 'words'], ['the first sound of the answer', 'sound']]) {
    const counted = row.turns.slice(1), got = counted.map((t) => t[key]).filter((v) => typeof v === 'number');
    line(row.voice, row.load, `${s(row.speech)} s`, to, s(row.turns[0]?.[key]), `**${s(middle(got))}**`, `**${s(got.length ? Math.max(...got) : null)}**`,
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
  console.log(`### Every turn: ${row.voice}, ${row.load}, the ${s(row.speech)} s sentence\n\nMeasured on ${on}. Seconds from the end of the speech, but for the last three: how long that part took.\n`);
  head('Turn', 'Words', 'Model asked', 'First sound', 'Hearing', 'Made-up model', 'Making the sound', 'Note');
  row.turns.forEach((t, i) => line(i || 'first', s(t.words), s(t.asked), s(t.sound), s(t.hearing), s(t.model), s(t.speaking), cell(t.note.join('; '))));
  console.log(`\nHeard: ${[...new Set(row.turns.map((t) => t.text))].map((t) => `“${cell(t)}”`).join(', ')}\n`);
}

console.log(`### What these numbers are

- The machine has no graphics card, so its processors also draw Fire's window (its page says: ${cell(r.drawing ?? 'nothing')}). It is a virtual machine on shared hardware: the same walk can differ from run to run.
- “Words” is the frame that shows the settled words. It holds the wait in which Fire makes sure the turn is over.
- “First sound” is when the first audible sample is due on the page's own sound clock. The machine has no speakers and no microphone: loudspeakers, a headset or a room would add their own delay.
- The answer comes from a made-up model on the same machine and is always “Heard you.”; its own time is the column “Made-up model”. A real model adds its thinking, and a longer first sentence takes longer to make.`);
