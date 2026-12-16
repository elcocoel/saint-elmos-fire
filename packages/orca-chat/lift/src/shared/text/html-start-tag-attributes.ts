// Lifted from: orca src/shared/text/html-start-tag-attributes.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** Lowercased attribute names to raw values, read in order so one value's text never counts as another attribute; the first occurrence wins. */
export function readStartTagAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>()
  for (const [, name, double, single, bare] of source.matchAll(
    /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  )) {
    const key = name.toLowerCase()
    if (!attributes.has(key)) {
      attributes.set(key, double ?? single ?? bare ?? '')
    }
  }
  return attributes
}
