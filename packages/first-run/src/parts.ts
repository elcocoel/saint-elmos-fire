// fire: alpha's setup parts (the engine's voiceChoices: Light, the base, with the first listener; Better; More
// languages, the second listener) and what their boxes speak (the engine's `speaks`, as its chooser picks among them).
import type { ChooserLanguage } from './chooser';
import type { VoiceChoice } from './frames';

/** Every box the parts bring. */
export function boxesOf(parts: readonly VoiceChoice[]): Set<string> {
  return new Set(parts.flatMap((part) => part.boxes ?? []));
}

export const speaks = (row: ChooserLanguage, boxes: ReadonlySet<string>) => !!row.speaks?.some((id) => boxes.has(id));
