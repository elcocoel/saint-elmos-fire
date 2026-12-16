// Where a terminal agent's floating voice sits (terminal-voice.tsx): a share of the free room around it, kept on this
// device.
/** Where the voice piece sits: its share of the free room across (0 left, 1 right) and down (0 top, 1 bottom). */
export type VoicePlace = Readonly<{ x: number; y: number }>;

export const VOICE_PLACE_KEY = 'fire.terminal-voice.place';
/** The terminal's top right, below its bar. */
export const DEFAULT_VOICE_PLACE: VoicePlace = { x: 1, y: 0 };

const share = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null);

export function readVoicePlace(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): VoicePlace {
  try {
    const kept = JSON.parse(storage?.getItem(VOICE_PLACE_KEY) ?? 'null') as Partial<VoicePlace> | null;
    const x = share(kept?.x);
    const y = share(kept?.y);
    return x !== null && y !== null ? { x, y } : DEFAULT_VOICE_PLACE;
  } catch {
    return DEFAULT_VOICE_PLACE;
  }
}

export function keepVoicePlace(place: VoicePlace, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
  try { storage?.setItem(VOICE_PLACE_KEY, JSON.stringify({ x: place.x, y: place.y })); } catch { /* this page keeps it */ }
}

export type Box = Readonly<{ left: number; top: number; width: number; height: number }>;

/** The piece's top left in the room: `place` as shares of the free room, the piece kept inside it. */
export function placeIn(room: Box, size: Readonly<{ width: number; height: number }>, place: VoicePlace) {
  return {
    left: room.left + place.x * Math.max(0, room.width - size.width),
    top: room.top + place.y * Math.max(0, room.height - size.height),
  };
}

/** The place a top left (in the room's coordinates) stands for, kept inside the room. */
export function placeAt(room: Box, size: Readonly<{ width: number; height: number }>, left: number, top: number): VoicePlace {
  const across = room.width - size.width;
  const down = room.height - size.height;
  return {
    x: across > 0 ? Math.min(1, Math.max(0, (left - room.left) / across)) : 0,
    y: down > 0 ? Math.min(1, Math.max(0, (top - room.top) / down)) : 0,
  };
}
