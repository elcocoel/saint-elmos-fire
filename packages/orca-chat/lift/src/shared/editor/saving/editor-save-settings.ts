// Lifted from: orca src/shared/editor/saving/editor-save-settings.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import type { EditorEndOfLine } from './editor-end-of-line'

export type EditorSaveSettings = {
  editorFormatOnSave?: boolean
  editorInsertFinalNewline?: boolean
  /** Line ending for files with no line breaks yet; absent means auto. */
  editorEndOfLine?: EditorEndOfLine
}
