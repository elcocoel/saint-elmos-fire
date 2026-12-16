// Orca's agent-reference-note wire text (stablyai/orca @ ccd4592, MIT).
export type CrewReference = Readonly<{ label: string; address: string }>;
const PUBLIC_ADDRESS = /^(?:orca_session_id:|dispatch:|run:|term_)[a-zA-Z0-9_-]+$/;
const WIRE_LINE = /^\[Orca agent "(?:[^"\\]|\\.)*": (\S+) — message it with orca orchestration send --to \1\]$/;

export function crewReferenceText(text: string, references: readonly CrewReference[]): string {
  const byAddress = new Map(references
    .filter(({ address, label }) => PUBLIC_ADDRESS.test(address) && text.includes(`@${label}`))
    .map((reference) => [reference.address, reference]));
  const notes = [...byAddress.values()].map(({ address, label }) => {
    const framed = label.replace(/[\r\n\u2028\u2029]/g, ' ').replace(/[\\"[\]]/g, '\\$&');
    return `[Orca agent "${framed}": ${address} — message it with orca orchestration send --to ${address}]`;
  });
  return notes.length ? `${text.trimEnd()}\n\n${notes.join('\n')}` : text;
}

export function displayCrewReferenceText(text: string): string {
  if (!text.includes('\n[Orca agent "')) return text;
  const lines = text.trimEnd().split('\n');
  const original = lines.length;
  while (lines.length && WIRE_LINE.test(lines[lines.length - 1])) lines.pop();
  return lines.length < original ? lines.join('\n').trimEnd() : text;
}
