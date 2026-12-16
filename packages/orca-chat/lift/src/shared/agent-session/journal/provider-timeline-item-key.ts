// Lifted from: orca src/shared/agent-session/journal/provider-timeline-item-key.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** The encoded key inside a provider-keyed journal record, independent of session and thread. */
export function spelledProviderTimelineItemKey(recordId: string): string | null {
  if (!recordId.startsWith('item:p:')) {
    return null
  }
  // Parts are URI-encoded; only separators retain literal colons and slashes.
  const scoped = recordId.slice(recordId.lastIndexOf(':') + 1)
  return scoped.slice(scoped.lastIndexOf('/') + 1)
}
