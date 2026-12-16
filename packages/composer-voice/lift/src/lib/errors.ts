// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Door binding (ADR-0109): browser/media error normalization lives once in the
 * shared web VOICE package; Fire re-binds it at its historical import path.
 */
export { describeError } from '../shared/voice-web/errors';
