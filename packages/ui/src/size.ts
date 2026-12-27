// fire: sizes as Fire writes them, and what an app's Get adds to this machine, said the same beside every Get.

/** A size the way Voice settings writes one ("744 MB", "4.7 GB"). */
export function gb(value: number): string {
  if (value < 1) return `${Math.round(value * 1000)} MB`;
  return `${value.toFixed(1).replace(/\.0$/, '')} GB`;
}

export function receiptSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1000)} KB`;
  return gb(bytes / 1e9);
}

/** What comes with an app where it is missing, and the space of it all ("With Node.js and Git Bash · 671 MB"); the size
 *  alone where nothing is missing. The names come from the engine (platform_data.json, needs). A size and a
 *  name's last two words stay together. */
export function takesLine({ with: along = [], bytes }: { with?: readonly string[]; bytes?: number }): string | undefined {
  const whole = (words: string) => words.replace(/ (?=\S+$)/, '\u00a0');
  const names = along.map(whole);
  const last = names.pop();
  const comes = last && `With ${names.length ? `${names.join(', ')} and ` : ''}${last}`;
  return [comes, bytes && whole(receiptSize(bytes))].filter(Boolean).join('\u00a0· ') || undefined;
}

/** What an app says beside its Get: the reason, and what Get adds. "Needs its command-line tool · 2.1 GB" is one line;
 *  a whole sentence keeps its own. */
export function getLines(app: { reason?: string; with?: readonly string[]; bytes?: number }): string[] {
  const parts = [app.reason, takesLine(app)].filter((part): part is string => Boolean(part));
  return app.reason?.startsWith('Needs ') && !app.reason.endsWith('.') ? [parts.join('\u00a0· ')] : parts;
}
