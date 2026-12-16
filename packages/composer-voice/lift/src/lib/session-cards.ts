// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export interface SessionCard {
  tag: string;
  payload: unknown;
}

/**
 * Live card chunks carry their JSON payload as text while the durable reader
 * returns the decoded value. Normalize that transport difference once, at the
 * generic card boundary, so consumers only inspect tags and typed payloads.
 * Non-JSON text remains text for card types whose payload is intentionally
 * scalar.
 */
export function normalizeSessionCard<T extends SessionCard>(
  card: T,
): Omit<T, 'payload'> & SessionCard {
  if (typeof card.payload !== 'string') return card;
  try {
    return { ...card, payload: JSON.parse(card.payload) as unknown };
  } catch {
    return card;
  }
}
