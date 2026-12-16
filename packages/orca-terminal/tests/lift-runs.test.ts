// The gate's comparison: Orca's own functions (lift/, imported straight from the copy) and what Fire's terminal runs
// (src/generated/terminal.js, the bundle the page imports) on the same input give the same answer. A difference means
// the bundle is stale or Fire's bridge changed Orca's behaviour.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as fire from '../src/generated/terminal.js'
import { stripTerminalSelectionGutter } from '../lift/src/shared/terminal/output/terminal-selection-gutter'
import { extractTerminalHttpLinks } from '../lift/src/shared/terminal/links/terminal-http-url-extraction'
import { extractTerminalFileLinks } from '../lift/src/shared/terminal/links/terminal-links'
import { terminalLinkClickBehaviorFor } from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation,
  isTerminalMiddleClickActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { resolveTerminalMinimumContrastRatio } from '../lift/src/shared/terminal-themes/terminal-contrast-correction'
import { resolveTerminalJisYenInput } from '@/components/terminal-pane/input/keyboard/terminal-jis-yen-input'
import { canCloseTerminalPane, terminalPaneCloseLabel } from '@/components/terminal-pane/layout/close/terminal-pane-close-affordance'
import { DEFAULT_LINK_OPENING_SETTINGS } from '../lift/src/shared/settings/default-link-opening-settings'
import { isMacPlatform } from '@/components/terminal-pane/links/terminal-link-open-hints'
import { appendNativeChatQuote, formatNativeChatQuote } from '../lift/src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { fencedCode } from '@/components/editor/contextual-copy/selection-copy'
import { stripHiddenPromptCharacters } from '../lift/src/shared/text/prompt-hidden-characters'
import { buildAgentSessionForkPrompt } from '../lift/src/shared/agent-session/conversation-context/agent-session-fork-context'
import { slugifyForWorkspaceName } from '../lift/src/shared/workspace/naming/workspace-name'
import { isTuiAgent } from '../lift/src/shared/agent-launch/catalog/tui-agent-config'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const selections = [
  '',
  'plain',
  '  ⏺ Read file\n    src/a.ts\n  done',
  '    def f():\n        return 1\n',
  '  a\r\n\r\n  b\r\n',
  'no gutter\n  but indented',
  '   \n   \n',
  '\t  tabbed\n  two'
]

test('copy: Fire writes what Orca writes, gutter trim on and off', () => {
  for (const selection of selections) {
    assert.equal(fire.terminalClipboardSelection(selection, true), stripTerminalSelectionGutter(selection), JSON.stringify(selection))
    assert.equal(fire.terminalClipboardSelection(selection, undefined), stripTerminalSelectionGutter(selection))
    assert.equal(fire.terminalClipboardSelection(selection, false), selection)
  }
})

const lines = [
  'See https://example.com/a/b?c=1 for more.',
  'error at src/app/main.ts:12:5 in build',
  '  at Object.<anonymous> (/srv/project/index.js:3:14)',
  'open ./README.md and ../docs/guide.md#L20',
  'file:///tmp/report.html and (http://localhost:5173/)',
  'Wrote packages/orca-terminal/src/index.ts',
  'nothing to link here',
  'C:\\work\\repo\\file.py:7 and https://a.b/c,',
  '[notes](docs/notes.md) and `app.tsx:3`'
]

test('links: Fire finds the links Orca finds, line for line', () => {
  for (const line of lines) {
    const urls = extractTerminalHttpLinks(line)
    const inside = (start: number, end: number) => urls.some(url => start < url.endIndex && end > url.startIndex)
    const files = extractTerminalFileLinks(line).filter(link => !inside(link.startIndex, link.endIndex))
    const found = fire.terminalLinksInLine(line)
    assert.deepEqual(found.filter(link => link.kind === 'url').map(link => [link.url, link.start, link.end]),
      urls.map(link => [link.url, link.startIndex, link.endIndex]), line)
    assert.deepEqual(found.filter(link => link.kind === 'file').map(link => link.kind === 'file' && [link.path, link.line, link.column, link.start, link.end]),
      files.map(link => [link.pathText, link.line, link.column, link.startIndex, link.endIndex]), line)
  }
})

test('link clicks: the same behaviour and gestures', () => {
  const settings = [undefined, null, {}, { terminalLinkClickBehavior: 'open' as const }, { terminalLinkClickBehavior: 'none' as const },
    { terminalLinkActionPopoverEnabled: false }, { terminalLinkClickBehavior: 'actions' as const, terminalLinkActionPopoverEnabled: false }]
  for (const value of settings) assert.equal(fire.terminalLinkClickBehaviorFor(value), terminalLinkClickBehaviorFor(value))
  assert.equal(fire.DEFAULT_LINK_OPENING_SETTINGS.terminalLinkClickBehavior, DEFAULT_LINK_OPENING_SETTINGS.terminalLinkClickBehavior)
  assert.equal(fire.DEFAULT_LINK_OPENING_SETTINGS.terminalUrlMiddleClickBehavior, DEFAULT_LINK_OPENING_SETTINGS.terminalUrlMiddleClickBehavior)
  for (const button of [0, 1, 2]) for (const metaKey of [false, true]) for (const ctrlKey of [false, true])
    for (const altKey of [false, true]) for (const shiftKey of [false, true]) {
      const event = { button, metaKey, ctrlKey, altKey, shiftKey }
      assert.equal(fire.isTerminalLinkActionActivation(event), isTerminalLinkActionActivation(event))
      assert.equal(fire.isTerminalMiddleClickActivation(event), isTerminalMiddleClickActivation(event))
      assert.equal(fire.isTerminalLinkDirectActivation(event), isTerminalLinkDirectActivation(event))
    }
})

test('contrast floor, JIS Yen and pane close: the same answers', () => {
  for (const background of ['#000000', '#ffffff', '#1e1e1e', '#fafafa', undefined, 'nonsense'])
    for (const surface of ['dark', 'light'] as const)
      for (const override of [undefined, 1, 4.5, 30, Number.NaN, 'x'])
        assert.equal(fire.resolveTerminalMinimumContrastRatio(background, surface, override), resolveTerminalMinimumContrastRatio(background, surface, override))
  for (const type of ['keydown', 'keypress', 'keyup'])
    for (const [code, key] of [['IntlYen', '¥'], ['Backslash', '\\'], ['IntlYen', '|']])
      for (const enabled of [true, false]) for (const isMac of [true, false]) {
        const event = { type, key, code, keyCode: 220, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
        assert.deepEqual(fire.resolveTerminalJisYenInput(event, { enabled, isMac }), resolveTerminalJisYenInput(event, { enabled, isMac }))
      }
  for (const paneCount of [1, 2, 3]) for (const showSplitButton of [true, false]) for (const isTabPinned of [true, false]) {
    assert.equal(fire.canCloseTerminalPane({ paneCount, showSplitButton, isTabPinned }), canCloseTerminalPane({ paneCount, showSplitButton, isTabPinned }))
    assert.equal(fire.terminalPaneCloseLabel(paneCount), terminalPaneCloseLabel(paneCount))
  }
})

test('the context menu files Orca ships are carried', () => {
  const menu = fs.readFileSync(path.join(PKG, 'lift/src/renderer/src/components/terminal-pane/context-menu/TerminalContextMenu.tsx'), 'utf8')
  assert.match(menu, /export function TerminalContextMenu|function TerminalContextMenu/)
})

// Orca's menu words, in the order its TerminalContextMenu.tsx writes them (the asset, not run): every t(key, words), the
// item components by the words their own files carry, the close row's label, and each separator.
function orcaMenuTokens(): string[] {
  const dir = path.join(PKG, 'lift/src/renderer/src/components')
  const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
  const menu = read('terminal-pane/context-menu/TerminalContextMenu.tsx')
  const body = menu.slice(menu.indexOf('<DropdownMenuContent'))
  const word = (file: string) => /t\(\s*'[^']+',\s*'([^']+)'/.exec(read(file))![1]
  const components: Record<string, string> = {
    AgentSessionContinuationMenuItem: word('agent-session-continuation/AgentSessionContinuationMenuItem.tsx'),
    AgentSessionContextCopyMenuItem: word('terminal-pane/clipboard/AgentSessionContextCopyMenuItem.tsx'),
    ClearPaneTitleMenuItem: word('terminal-pane/titles/ClearPaneTitleMenuItem.tsx'),
    TerminalQuickCommandsSubmenu: 'Quick Commands'
  }
  const tokens: string[] = []
  const pattern = /<DropdownMenuSeparator|<(\w+MenuItem|TerminalQuickCommandsSubmenu)\b|\bt\(\s*'([^']+)',\s*(['"])((?:(?!\3).)*)\3|\{closePaneLabel\}/g
  for (const match of body.matchAll(pattern)) {
    if (match[0].startsWith('<DropdownMenuSeparator')) tokens.push('—')
    else if (match[1]) { if (components[match[1]]) tokens.push(components[match[1]]) }
    else if (match[0] === '{closePaneLabel}') tokens.push('{close}')
    else if (!/Tooltip|Copied|copied|Unable|failed/i.test(match[2])) tokens.push(match[4])
  }
  return tokens
}

test('context menu: Fire builds Orca\'s rows, words, order and separators', () => {
  const all = {
    paneCount: 2, anyPaneExpanded: false, menuPaneExpanded: true, showSplitButton: true, isTabPinned: false, hasSelection: true,
    canContinueInNewSession: true, canToggleNativeChat: true, isNativeChatView: true, canResumeInNewNativeChat: false,
    hasCustomPaneTitle: true, canCopyAgentSessionId: true, canCopyOrcaSessionId: true
  }
  const fireTokens = fire.terminalContextMenuItems(all).flatMap(item =>
    [...(item.separatorBefore ? ['—'] : []), item.id === 'closePane' ? '{close}' : item.label])
  // Orca's file writes both words of each either/or row (chat view or not; expanded or not; the resume branch); the
  // facts above take the first of each, so the others drop out of Orca's list here.
  const orca = orcaMenuTokens()
  const skip = new Map([['Continue in chat', 2], ['Expand Pane', 1]])
  const taken = orca.filter(token => {
    const left = skip.get(token)
    if (!left) return true
    skip.set(token, left - 1)
    return false
  })
  assert.deepEqual(fireTokens, taken)
  assert.equal(fire.terminalContextMenuItems(all).find(item => item.id === 'closePane')?.label, terminalPaneCloseLabel(2))
  // The other branch of each either/or row.
  const other = fire.terminalContextMenuItems({ ...all, isNativeChatView: false, menuPaneExpanded: false }).map(item => item.label)
  assert.ok(other.includes('Continue in chat') && other.includes('Expand Pane'))
  const resume = fire.terminalContextMenuItems({ ...all, canToggleNativeChat: false, canResumeInNewNativeChat: true })
  assert.ok(resume.some(item => item.id === 'resumeInChat' && item.label === 'Continue in chat'))
  // A plain one-pane terminal: no equalize, expand, pane title, session ids or close (Orca's conditions).
  const plain = fire.terminalContextMenuItems({ ...all, paneCount: 1, menuPaneExpanded: false, canContinueInNewSession: false,
    canToggleNativeChat: false, isNativeChatView: false, hasCustomPaneTitle: false, canCopyAgentSessionId: false,
    canCopyOrcaSessionId: false, showSplitButton: false }).map(item => item.id)
  assert.deepEqual(plain, ['copy', 'addToChat', 'selectAll', 'paste', 'quickCommands', 'fork', 'copyContext', 'splitRight',
    'splitDown', 'setTitle', 'copyTerminalId', 'copyPaneId', ...(canCloseTerminalPane({ paneCount: 1, showSplitButton: false, isTabPinned: false }) ? ['closePane'] : []),
    'clearScreen', 'resetTerminal'])
  // What Fire leaves out, each with its reason.
  for (const [id, why] of Object.entries(fire.FIRE_TERMINAL_MENU_LEAVES_OUT)) assert.ok(why && why.length > 20, id)
})

test('link activation: Orca\'s gestures, Orca\'s popover rows (System Browser only: Fire has no Orca browser)', () => {
  const url = { kind: 'url' as const, text: 'https://a.b/c', start: 0, end: 13, url: 'https://a.b/c' }
  const file = { kind: 'file' as const, text: 'src/a.ts:3', start: 0, end: 10, path: 'src/a.ts', line: 3, column: null }
  const mac = isMacPlatform()
  const direct = { button: 0, metaKey: mac, ctrlKey: !mac, altKey: false, shiftKey: false, clientX: 4, clientY: 5, preventDefault() {} }
  const plain = { ...direct, metaKey: false, ctrlKey: false }
  const middle = { ...plain, button: 1 }
  for (const plainClickBehavior of ['actions', 'open', 'none'] as const)
    for (const middleClickBehavior of ['actions', 'open', 'none'] as const)
      for (const event of [direct, plain, middle])
        for (const link of [url, file]) {
          const opened: string[] = []
          const requests: Array<{ primary: { label: string }; kind: string; destination: string }> = []
          const context = {
            paneId: 0, pointerGesture: { canRequestAction: () => true, dispose() {} }, claimPtyMouse: () => true,
            request: (request: { primary: { label: string }; kind: string; destination: string }) => requests.push(request),
            focusTerminal() {}, plainClickBehavior, middleClickBehavior
          }
          const took = fire.activateTerminalLink(event as unknown as MouseEvent, link, context as never,
            { url: value => opened.push('url:' + value), file: value => opened.push('file:' + value) })
          // Orca: direct activation opens; otherwise its requestTerminalLinkAction decides, and a middle click is a URL's only.
          const isDirect = event === direct
          const isMiddle = event === middle
          const behaviour = isMiddle ? middleClickBehavior : plainClickBehavior
          const asks = !isDirect && !(isMiddle && link.kind === 'file') && behaviour !== 'none'
          assert.equal(took, isDirect || asks, JSON.stringify([plainClickBehavior, middleClickBehavior, event.button, link.kind]))
          if (isDirect || (asks && behaviour === 'open')) assert.equal(opened.length, 1)
          if (asks && behaviour === 'actions') {
            assert.equal(requests.length, 1)
            assert.equal(requests[0].primary.label, link.kind === 'url' ? 'System Browser' : 'Open file')
          }
        }
})


// Row 58: the menu's agent-session rows. Orca's own functions (lift/) and the bundle on the same input; the words Fire
// shows read from Orca's own files (TerminalAgentSessionForkDialog.tsx, NativeChatCopyOrcaSessionIdMenuItem's caller,
// terminal-agent-session-fork.ts, ReviewNotesSendMenuContent.tsx), so a re-lift that changes them fails here.
const orcaWords = (file: string) => {
  const text = fs.readFileSync(path.join(PKG, 'lift/src/renderer/src/components', file), 'utf8')
  return new Map([...text.matchAll(/\bt(?:ranslate)?\(\s*'([^']+)',\s*(['"])((?:(?!\2).)*)\2/gs)].map(m => [m[1], m[3]]))
}

test('Add to chat: the quote is Orca\'s (terminalPaneMenuAddToChat), hidden characters stripped as its menu strips them', () => {
  const cases: Array<[string, string | null]> = [['ls -la\nfoo  \n\n', 'zsh'], ['  ', 'zsh'], ['a ```b``` c', null],
    ['x y', 'Codex'], ['tag\u{E0041}​hidden', 'Terminal 2']]
  for (const [selection, title] of cases) {
    const text = selection.replace(/\s+$/, '')
    const orca = text.trim() ? formatNativeChatQuote(`${title || 'Terminal'}\n${fencedCode(text)}`) : null
    assert.equal(fire.terminalAddToChatQuote(selection, title), orca, JSON.stringify(selection))
    if (orca) {
      const { text: stripped, removed } = stripHiddenPromptCharacters(orca)
      const fireText = fire.addToChatQuoteText(orca)
      assert.equal(fireText.text, stripped)
      assert.equal(fireText.notice === null, !removed)
    }
  }
  assert.equal(fire.appendNativeChatQuote('draft  \n', '> q\n\n'), appendNativeChatQuote('draft  \n', '> q\n\n'))
  assert.equal(fire.appendNativeChatQuote('', '> q\n\n'), appendNativeChatQuote('', '> q\n\n'))
  const words = orcaWords('editor/review-note-delivery/ReviewNotesSendMenuContent.tsx')
  assert.equal(fire.ADD_TO_CHAT_WORDS.newAgent, words.get('auto.components.editor.ReviewNotesSendMenuContent.a49800405b'))
  assert.equal(fire.ADD_TO_CHAT_WORDS.terminalGone, words.get('auto.components.editor.ReviewNotesSendMenu.terminalGone'))
  assert.equal(fire.ADD_TO_CHAT_WORDS.label, orcaWords('native-chat/selection-quotes/AddToChatMenu.tsx').get('components.native-chat.addSelectionToChat'))
  const now = 10 * 86_400_000
  for (const ago of [5_000, 90_000, 3 * 3_600_000, 3 * 86_400_000]) assert.match(fire.addToChatTimeAgo(now - ago, now), /^(just now|\d+[mhd] ago)$/)
})

test('Fork Agent Session…: Orca\'s fork prompt, names and words', () => {
  const captured = 'user$ make\nbuilding...\n```\ndone\n'
  for (const agent of ['codex', 'claude', null]) {
    assert.equal(fire.terminalForkPrompt(captured, 'tab:leaf', agent),
      buildAgentSessionForkPrompt({ capturedText: captured, sourceLabel: 'tab:leaf', agentLabel: agent as never }))
  }
  assert.equal(fire.terminalForkPrompt('   \n', 'tab:leaf', null), null)
  assert.equal(fire.forkAgentOf('codex', 'claude'), 'codex')
  assert.equal(fire.forkAgentOf('not-an-agent', 'claude'), 'claude')
  assert.equal(fire.forkAgentOf(null, null), null)
  for (const [name, branch] of [['main', 'main'], [null, 'feature/x'], ['Ünïcode Name!', 'b'], ['', '---']] as const) {
    const names = fire.forkWorkspaceNames(name, branch)
    assert.equal(names.name, slugifyForWorkspaceName(`${name || branch}-fork`) || 'session-fork')
    assert.ok(names.displayName.startsWith('Fork of '))
  }
  const dialog = orcaWords('terminal-pane/session-fork/TerminalAgentSessionForkDialog.tsx')
  for (const [key, id] of [['title', '64e292e8e3'], ['description', '619b5a35d2'], ['topLevel', '620461df22'],
    ['topLevelBody', '0c8a8629b1'], ['copyContext', '17fc841e59'], ['creating', '2b10412cfc'], ['createFork', '9d25de2920']] as const) {
    assert.equal(fire.FORK_WORDS[key], dialog.get(`auto.components.terminal.pane.TerminalAgentSessionForkDialog.${id}`), key)
  }
})

test('Hand off and Copy Orca Session ID: Orca\'s gate and words', () => {
  for (const agent of ['codex', 'claude', 'gemini', 'bash', '', null, 42]) assert.equal(fire.canContinueAgentSessionInNewSession(agent), isTuiAgent(agent))
  assert.equal(fire.isContinuationAgentAllowed('codex', 'codex', false), true)
  const menu = orcaWords('terminal-pane/context-menu/TerminalContextMenu.tsx')
  for (const [key, id] of [['label', 'copyOrcaSessionId'], ['tooltip', 'orcaSessionIdTooltip'], ['copied', 'orcaSessionIdCopied'],
    ['failed', 'orcaSessionIdCopyFailed']] as const) {
    assert.equal(fire.ORCA_SESSION_ID_WORDS[key], menu.get(`components.terminalPane.TerminalContextMenu.${id}`), key)
  }
  assert.deepEqual(Object.keys(fire.FIRE_TERMINAL_MENU_LEAVES_OUT), [])
})
