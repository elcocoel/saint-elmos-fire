// fire host file: Monaco's theme drawn from our tokens, in
// place of Orca's use-monaco-theme (vs / vs-dark plus a plugin theme). Monaco takes hex colours, so each role is read
// from the live tokens (getComputedStyle on a probe, then a 1×1 canvas for any CSS colour form: rgb(), color-mix(),
// oklch()) when a viewer mounts and again on every theme or mode change (the appearance attributes on <html>). One
// look: nothing is hand-rolled; the words of the code take the theme's code colours (monaco-code-rules.ts).
import { useEffect, useState } from 'react'
import { codeRules } from './monaco-code-rules'
import { monaco } from './monaco-setup'

export const MONACO_TOKEN_THEME = 'elmo-files'

/** Monaco's colour roles, each from the token that plays it. */
const ROLES: Readonly<Record<string, string>> = {
  'editor.background': '--background',
  'editor.foreground': '--code-text',
  'editorLineNumber.foreground': '--text-tertiary',
  'editorLineNumber.activeForeground': '--text-secondary',
  'editor.lineHighlightBackground': '--tint',
  'editor.lineHighlightBorder': '--tint',
  'editor.selectionBackground': '--text-selection',
  'editor.inactiveSelectionBackground': '--tint',
  'editor.findMatchBackground': '--accent-muted',
  'editor.findMatchHighlightBackground': '--accent-subtle',
  'editorCursor.foreground': '--accent',
  'editorIndentGuide.background1': '--hairline',
  'editorWhitespace.foreground': '--hairline',
  'editorWidget.background': '--surface-elevated',
  'editorWidget.border': '--hairline',
  'editorWidget.foreground': '--text-primary',
  'input.background': '--surface-card',
  'input.foreground': '--text-primary',
  'input.border': '--hairline',
  'focusBorder': '--border-focus',
  'scrollbarSlider.background': '--tint',
  'scrollbarSlider.hoverBackground': '--hairline',
  'scrollbarSlider.activeBackground': '--border',
  'editorGutter.background': '--background',
  // Brackets by depth: Monaco goes through these three, then starts again.
  'editorBracketHighlight.foreground1': '--code-type',
  'editorBracketHighlight.foreground2': '--code-number',
  'editorBracketHighlight.foreground3': '--code-function',
  'editorBracketHighlight.unexpectedBracket.foreground': '--status-error',
}

let canvas: HTMLCanvasElement | null = null

function toHex(color: string): string | null {
  canvas ??= document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.clearRect(0, 0, 1, 1)
  context.fillStyle = '#000000'
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
  const byte = (value: number) => value.toString(16).padStart(2, '0')
  return `#${byte(r!)}${byte(g!)}${byte(b!)}${a === 255 ? '' : byte(a!)}`
}

/** The tokens' current colours as Monaco's theme, and whether the ground is dark. */
export function readTokenTheme(root: HTMLElement = document.body): { colors: Record<string, string>; rules: ReturnType<typeof codeRules>; dark: boolean } {
  const probe = document.createElement('span')
  probe.style.display = 'none'
  root.appendChild(probe)
  const read = (token: string) => {
    probe.style.color = `var(${token})`
    return toHex(getComputedStyle(probe).color)
  }
  const colors: Record<string, string> = {}
  let rules: ReturnType<typeof codeRules> = []
  try {
    for (const [role, token] of Object.entries(ROLES)) {
      const hex = read(token)
      if (hex) colors[role] = hex
    }
    rules = codeRules(read)
  } finally {
    probe.remove()
  }
  const ground = colors['editor.background'] ?? '#ffffff'
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(ground.slice(i, i + 2), 16))
  const dark = 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 128
  return { colors, rules, dark }
}

function defineTokenTheme(root: HTMLElement | undefined, light: string, night: string): string {
  const { colors, rules, dark } = readTokenTheme(root)
  monaco.editor.defineTheme(MONACO_TOKEN_THEME, { base: dark ? 'vs-dark' : 'vs', inherit: true, rules, colors })
  const choice = dark ? night : light
  const name = choice === 'fire' ? MONACO_TOKEN_THEME : choice
  monaco.editor.setTheme(name)
  return name
}

/** The token theme's name, defined now and redefined whenever the appearance changes. */
export function useMonacoTokenTheme(root?: HTMLElement | null, light = 'fire', night = 'fire'): string {
  const [name, setName] = useState(() => defineTokenTheme(root ?? undefined, light, night))
  useEffect(() => {
    let frame = 0
    const redefine = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setName(defineTokenTheme(root ?? undefined, light, night)))
    }
    redefine()
    const observer = new MutationObserver(redefine)
    observer.observe(document.documentElement, { attributes: true })
    observer.observe(document.body, { attributes: true })
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
    scheme?.addEventListener?.('change', redefine)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      scheme?.removeEventListener?.('change', redefine)
    }
  }, [root, light, night])
  return name
}

/** The editor's type from our tokens: the mono family and the large mono size (13 px today, Orca's editor default). */
export function readTokenTypography(root: HTMLElement = document.body): { fontFamily: string; fontSize: number } {
  const probe = document.createElement('span')
  probe.style.cssText = 'display:none;font-family:var(--font-mono);font-size:var(--mono-large-size)'
  root.appendChild(probe)
  try {
    const style = getComputedStyle(probe)
    return { fontFamily: style.fontFamily, fontSize: Number.parseFloat(style.fontSize) || 0 }
  } finally {
    probe.remove()
  }
}
