// Lifted from: orca src/shared/native-chat/input/questions/native-chat-ask-option-preview.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** The option's preview as Claude shows it: a non-blank string, kept verbatim. */
export function askOptionPreview(option: unknown): string | null {
  return option &&
    typeof option === 'object' &&
    'preview' in option &&
    typeof option.preview === 'string' &&
    // Why not trim(): history rescans run this per option, and trim copies the whole preview.
    /\S/.test(option.preview)
    ? option.preview
    : null
}
