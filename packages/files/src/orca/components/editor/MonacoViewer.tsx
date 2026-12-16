// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/MonacoEditor.tsx (the Editor element and its
// options: no minimap, no scrolling past the last line, line numbers, the line highlight, automatic layout, smooth
// scrolling, tab size 2, Orca's typography; a reveal at a line)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The viewer is read-only. FileTextEditor supplies a separate writable model and owns saving.
//   2. The content is controlled (`value`): a file changed on disk (the viewer's poll) shows its new text in place.
//   3. Theme and type from our tokens (../../lib/monaco-token-theme.ts) in place of Orca's settings and themes.
//   4. Word wrap is the host's switch (Orca: the editorWordWrap setting through its actions menu).
//   5. A reveal (the link's line and column) centres the line and puts the cursor there, as Orca's reveal scheduler
//      does for an opened file link.
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import Editor from '@monaco-editor/react'
import { useScopedCommands } from '@elmo/surface/keys'
import { fail, ok } from '@elmo/surface/command-kit'
import type { editor } from 'monaco-editor'
import { formatSelectionReference, formatCopiedSelectionWithContext } from './selection-copy'
import type { EditorSettings } from '../../../editor-settings'
import { knownMonacoLanguage, monacoLanguageForFilename } from '../../lib/monaco-setup'
import { readTokenTypography, useMonacoTokenTheme } from '../../lib/monaco-token-theme'
import { detectLanguage } from '../../shared/editor-language/editor-language-detect'

export type MonacoViewerProps = {
  /** The file's absolute path: its model's identity and its language. */
  filePath: string
  modelPath?: string
  onEdit?: (text: string, event: editor.IModelContentChangedEvent, revision: number) => void
  onEditStart?: (revision: number) => void
  content: string
  revealLine?: number | null
  revealColumn?: number | null
  wordWrap?: boolean
  /** Markdown's Source view forces the language. */
  language?: string
  relativePath?: string
  settings?: EditorSettings
  findRequest?: number
  onAdd?: (text: string) => void
  onNotice?: (text: string) => void
}

export default function MonacoViewer({ filePath, modelPath, onEdit, onEditStart, content, revealLine, revealColumn, wordWrap = false, language: forced, relativePath, settings, findRequest, onAdd, onNotice }: MonacoViewerProps): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const [mounted, setMounted] = useState(false)
  const theme = useMonacoTokenTheme(null, settings?.lightTheme, settings?.darkTheme)
  const actions = useRef({ onAdd, onNotice })
  actions.current = { onAdd, onNotice }
  const typography = useMemo(() => readTokenTypography(), [])
  const language = useMemo(
    () => knownMonacoLanguage(forced ?? detectLanguage(filePath, content.slice(0, 256), monacoLanguageForFilename)),
    // The language follows the file, not every reload of its text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filePath, forced],
  )

  useEffect(() => {
    const ed = editorRef.current
    if (!mounted || !ed || !revealLine) return
    const lineNumber = Math.min(revealLine, ed.getModel()?.getLineCount() ?? revealLine)
    const column = revealColumn && revealColumn > 0 ? revealColumn : 1
    ed.setPosition({ lineNumber, column })

    ed.revealLineInCenter(lineNumber)
  }, [mounted, revealLine, revealColumn])

  useEffect(() => {
    if (mounted && findRequest) editorRef.current?.trigger('viewer', 'actions.find', null)
  }, [mounted, findRequest])

  // Replace in editor's key runs this (the window as data), in the editor that holds the key: only an editor being edited.
  useScopedCommands('editor', root, {
    'editor.replace': { description: 'Open the edited file’s find and replace bar (Replace in editor).', run: () => {
      if (!onEdit || !editorRef.current) return fail('unavailable', 'This file is not being edited.')
      void editorRef.current.getAction('editor.action.startFindReplaceAction')?.run()
      return ok({ said: 'The replace bar is open.' })
    } },
  }, { enabled: !!onEdit })

  useEffect(() => {
    const element = root.current
    const copyContext = () => { void editorRef.current?.getAction('fire.copyContext')?.run() }
    element?.addEventListener('fire-copy-editor-context', copyContext)
    return () => element?.removeEventListener('fire-copy-editor-context', copyContext)
  }, [])

  return (
    <div ref={root} data-font-smoothing={settings?.smoothing} className="fm-file-monaco" data-file-monaco="">
      <Editor
        height="100%"
        path={modelPath ?? `file://${filePath}`}
        language={language}
        value={content}
        theme={theme}
        loading={null}
        onChange={(value, event) => {
          const revision = editorRef.current?.getModel()?.getAlternativeVersionId()
          if (value !== undefined && revision !== undefined) onEdit?.(value, event, revision)
        }}
        onMount={(ed) => {
          editorRef.current = ed
          const revision = ed.getModel()?.getAlternativeVersionId()
          if (revision !== undefined) onEditStart?.(revision)
          setMounted(true)
          if (!settings) return
          const context = () => {
            const selection = ed.getSelection()
            const model = ed.getModel()
            if (!selection || selection.isEmpty() || !model) return null
            return { selection, selectedText: model.getValueInRange(selection), relativePath: relativePath ?? filePath, language }
          }
          ed.addAction({
            id: 'fire.copyContext', label: 'Copy Context', precondition: 'editorHasSelection',
            contextMenuGroupId: '9_cutcopypaste', run: async () => {
              const args = context()
              if (!args) return
              try { await navigator.clipboard.writeText(formatCopiedSelectionWithContext(args) ?? formatSelectionReference(args)) }
              catch { actions.current.onNotice?.('Failed to copy selection') }
            },
          })
          ed.addAction({
            id: 'fire.addSelection', label: 'Add to Chat', precondition: 'editorHasSelection',
            contextMenuGroupId: '9_cutcopypaste', run: () => {
              const args = context()
              if (args) actions.current.onAdd?.(formatSelectionReference(args))
            },
          })
        }}
        options={{
          readOnly: !onEdit,
          domReadOnly: !onEdit,
          dropIntoEditor: { enabled: false },
          minimap: { enabled: settings?.minimap ?? false },
          scrollBeyondLastLine: false,
          lineNumbers: 'on',
          renderLineHighlight: 'line',
          automaticLayout: true,
          tabSize: 2,
          wordWrap: wordWrap ? 'on' : 'off',
          smoothScrolling: true,
          cursorSmoothCaretAnimation: 'off',
          padding: { top: 0 },
          fontFamily: settings?.fontFamily || typography.fontFamily,
          fontWeight: settings?.fontWeight ? String(settings.fontWeight) : undefined,
          lineHeight: settings?.lineHeight || undefined,
          fontLigatures: settings?.ligatures,
          ...(typography.fontSize ? { fontSize: settings?.fontSize || typography.fontSize } : {}),
          contextmenu: true,
        }}
        saveViewState={false}
        keepCurrentModel={false}
      />
    </div>
  )
}
