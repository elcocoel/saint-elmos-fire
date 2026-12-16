'use client';

/**
 * Browser/media failures are often DOMExceptions or plain objects with a
 * useful `name` but an empty `message` (common in embedded Chromium flows).
 * Normalize them into something the operator can actually act on.
 *
 * Moved verbatim from a door (ADR-0109): the doors re-export this one
 * implementation; there is no per-door copy.
 */
export function describeError(error: unknown, fallback = 'Unknown error'): string {
  if (typeof error === 'string') {
    return error.trim() || fallback;
  }

  if (!error) return fallback;

  if (error instanceof Error) {
    const name = error.name?.trim();
    const message = error.message?.trim();
    if (message && name && name !== 'Error' && !message.startsWith(`${name}:`)) {
      return `${name}: ${message}`;
    }
    if (message) return message;
    if (name && name !== 'Error') return name;
    return fallback;
  }

  if (typeof error === 'object') {
    const { name, message, reason } = error as {
      name?: unknown;
      message?: unknown;
      reason?: unknown;
    };
    const normName = typeof name === 'string' ? name.trim() : '';
    const normMessage = typeof message === 'string' ? message.trim() : '';
    const normReason = typeof reason === 'string' ? reason.trim() : '';
    const detail = normMessage || normReason;
    if (detail && normName && !detail.startsWith(`${normName}:`)) {
      return `${normName}: ${detail}`;
    }
    if (detail) return detail;
    if (normName) return normName;
    try {
      const json = JSON.stringify(error);
      if (json && json !== '{}' && json !== 'null') return json;
    } catch {
      // ignore stringify failure and fall through to the fallback.
    }
  }

  return fallback;
}
