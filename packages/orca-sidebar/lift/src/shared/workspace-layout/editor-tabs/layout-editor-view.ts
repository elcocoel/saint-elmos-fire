// Lifted from: orca src/shared/workspace-layout/editor-tabs/layout-editor-view.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// Keep transient diff/conflict/preview/check-details file facts in memory so windows can rebuild tabs with no saved file record.

import type { EditorTabView } from '../../editor/views/editor-tab-view-types'
import type { LayoutEditorFile } from '../workspace-layout-model'

export type LayoutEditorView = {
  view: EditorTabView
  file: { worktreeId?: string } & Pick<
    LayoutEditorFile,
    | 'filePath'
    | 'relativePath'
    | 'language'
    | 'runtimeEnvironmentId'
    | 'externalSshTargetId'
    | 'readOnly'
  >
}
