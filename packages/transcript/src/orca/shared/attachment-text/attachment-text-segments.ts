// Ported from stablyai/orca @ ccd4592: src/shared/attachment-text/attachment-text-segments.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: none (verbatim).
export function attachmentTextSegments(text: string): string[] {
  const segments: string[] = []
  let line = ''
  let columns = 0
  for (const character of text) {
    line += character
    columns++
    if (character === '\n' || columns === 256) {
      segments.push(line)
      line = ''
      columns = 0
    }
  }
  if (line || !segments.length) {
    segments.push(line)
  }
  return segments
}
