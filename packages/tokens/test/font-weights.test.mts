import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

/** The weight a font file is drawn at: usWeightClass in its OS/2 table. */
function drawnWeight(file: string): number {
  const bytes = readFileSync(path.join(root, 'packages/composer-voice/lift/public', file));
  for (let at = 12; at < 12 + bytes.readUInt16BE(4) * 16; at += 16) {
    if (bytes.toString('latin1', at, at + 4) === 'OS/2') return bytes.readUInt16BE(bytes.readUInt32BE(at + 8) + 4);
  }
  throw new Error(`${file} has no OS/2 table`);
}

/** Every weight Fire's own code names: `font-weight: 600`, `var(--font-weight-semibold)`, `font-semibold`. */
function weightsAskedFor(): Map<number, string> {
  const named = new Map([...read('packages/tokens/src/tokens.generated.css').matchAll(/--font-weight-(\w+):\s*(\d+)/g)].map(m => [m[1]!, Number(m[2])]));
  const asked = new Map<number, string>();
  for (const folder of ['packages', 'apps/fire']) {
    for (const file of readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' })) {
      if (!/(^|\/)src\/.*\.(css|tsx?)$/.test(file) || /node_modules|(^|\/)lift\/ref\//.test(file)) continue;
      const text = read(path.join(folder, file));
      for (const [, weight] of text.matchAll(/font-weight:\s*(\d+)\s*[;}!]/g)) asked.set(Number(weight), file);
      for (const [, name] of text.matchAll(/(?:--font-weight-|\bfont-)(medium|semibold|bold|extrabold|black)\b/g)) asked.set(named.get(name!)!, file);
    }
  }
  return asked;
}

test('every DM Sans weight Fire asks for is drawn from its own file', () => {
  const faces = [...read('packages/tokens/src/fonts.css').matchAll(/@font-face \{ font-family: 'DM Sans'; src: url\('([^']+)'\)[^}]*?font-weight: ([^;]+);/g)]
    .map(([, file, weight]) => ({ file: file!, weight: weight! }));
  assert.ok(faces.length > 1);
  // One weight a file, and the file really is that weight. A range (`100 900`) draws every weight with one file.
  for (const { file, weight } of faces) assert.equal(weight, String(drawnWeight(file)), `${file} is declared at its own weight`);
  const own = faces.map(face => Number(face.weight));
  const asked = weightsAskedFor();
  assert.ok(asked.has(500) && asked.has(600) && asked.has(700), 'the weights in the code were found');
  const heaviest = Math.max(...own);
  for (const [weight, file] of asked) {
    if (weight <= 400 || weight > heaviest) continue; // over the heaviest, the browser takes the heaviest
    // A weight between two (550, 650) is drawn with the next heavier file.
    const wanted = weight % 100 ? Math.ceil(weight / 100) * 100 : weight;
    assert.ok(own.includes(wanted), `${file} asks for ${weight}, and fonts.css has no DM Sans ${wanted}`);
  }
});

test("an agent's bold is drawn bold", () => {
  assert.match(read('packages/composer-voice/lift/src/shared/transcript-widgets/MarkdownView.tsx'), /<strong className="font-bold /);
});
