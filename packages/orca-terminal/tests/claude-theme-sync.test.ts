// Match Claude Code to the terminal theme (row 44): Orca's own code and Fire's, on the same input, in scratch homes.
// - the colours: Orca's claudeCodeThemeFromTerminal (lift) and what the page runs (the bundle) agree;
// - the file steps: Orca's syncClaudeCodeThemeConfigDirs (lift, run here on scratch files) and Fire's engine port
//   (engine/fire_engine/claude_theme_sync.py) leave the same settings.json, theme file and record after each step;
// - the stand-down: neither takes a theme the other set, and Orca's own check reads Fire's as the user's pick.
// Nothing here touches the real home: HOME points at a fresh temporary folder for every run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as fire from '../src/generated/terminal.js'
import { claudeCodeThemeFromTerminal } from '../lift/src/main/claude/theme-sync/claude-code-theme'
import { syncClaudeCodeThemeConfigDirs } from '../lift/src/main/claude/theme-sync/claude-code-theme-sync'
import { setProbedClaudeCliVersion } from '../lift/src/main/claude/cli-capabilities/claude-hook-event-versions'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const PYTHON = [path.join(REPO, '.venv/bin/python'), path.join(REPO, '.venv/Scripts/python.exe')].find((p) => fs.existsSync(p)) ?? 'python3'

const palettes = [
  { background: '#1e1e1e', foreground: '#d4d4d4', red: '#f14c4c', green: '#23d18b', yellow: '#f5f543', blue: '#3b8eea',
    magenta: '#d670d6', cyan: '#29b8db', brightCyan: '#29b8db', brightMagenta: '#d670d6', selectionBackground: '#264f78' },
  { background: '#ffffff', foreground: '#1f2328', red: '#cf222e', green: '#116329', yellow: '#4d2d00', blue: '#0969da',
    magenta: '#8250df', cyan: '#1b7c83', selectionBackground: '#0969da33' },
  { background: 'rgb(20, 20, 30)', foreground: 'rgb(240, 240, 240)' },
  { background: '#000000' },
  null
]

test('Claude Code colours: the page runs Orca’s claudeCodeThemeFromTerminal', () => {
  for (const palette of palettes) {
    const orca = claudeCodeThemeFromTerminal(palette)
    const page = fire.claudeCodeTheme(palette)
    assert.deepEqual(page, orca && { ...orca, name: 'Fire' }, JSON.stringify(palette))
    // Orca's syncTarget: on with readable colours, on without (null: leave Claude Code alone), off (the base to restore).
    assert.deepEqual(fire.claudeCodeThemeSyncTarget(true, palette), orca ? { enabled: true, theme: { ...orca, name: 'Fire' } } : null)
    assert.deepEqual(fire.claudeCodeThemeSyncTarget(false, palette), { enabled: false, terminalBase: orca?.base ?? 'dark' })
  }
})

type Step =
  | { op: 'settings'; value: Record<string, unknown> | null }
  | { op: 'version'; value: string | null }
  | { op: 'sync'; target: { enabled: true; theme: Record<string, unknown> } | { enabled: false; terminalBase: string } }

/** What a folder holds, with each app's own names put the same: Orca's orca.json / custom:orca, Fire's fire.json / custom:fire. */
function snapshot(home: string, app: 'orca' | 'fire', record: string): Record<string, unknown> {
  const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null)
  const claude = path.join(home, '.claude')
  const same = (text: string | null) => text?.replaceAll(`custom:${app}`, 'custom:APP').replace(app === 'orca' ? '"name": "Orca"' : '"name": "Fire"', '"name": "APP"') ?? null
  const recordText = read(record)?.replaceAll(JSON.stringify(path.join(home, 'OWNER')), '"OWNER"').replaceAll(home, 'HOME') ?? null
  return {
    settings: same(read(path.join(claude, 'settings.json'))),
    backup: same(read(path.join(claude, 'settings.json.bak'))),
    theme: same(read(path.join(claude, 'themes', `${app}.json`))),
    record: recordText && JSON.parse(recordText)
  }
}

async function runOrca(steps: Step[]): Promise<Record<string, unknown>[]> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-claude-theme-'))
  const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
  process.env.HOME = home
  delete process.env.CLAUDE_CONFIG_DIR
  fs.mkdirSync(path.join(home, '.claude'))
  const snapshots: Record<string, unknown>[] = []
  try {
    for (const step of steps) {
      if (step.op === 'settings') writeSettings(home, step.value)
      else if (step.op === 'version') setProbedClaudeCliVersion(step.value)
      else await syncClaudeCodeThemeConfigDirs(step.target as never, path.join(home, 'OWNER'))
      snapshots.push(snapshot(home, 'orca', path.join(home, '.orca', 'claude-theme-sync.json')))
    }
  } finally {
    process.env.HOME = saved.HOME
    if (saved.CLAUDE_CONFIG_DIR !== undefined) process.env.CLAUDE_CONFIG_DIR = saved.CLAUDE_CONFIG_DIR
    fs.rmSync(home, { recursive: true, force: true })
  }
  return snapshots
}

function writeSettings(home: string, value: Record<string, unknown> | null) {
  const file = path.join(home, '.claude', 'settings.json')
  if (value === null) fs.rmSync(file, { force: true })
  else fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

const PORT_DRIVER = `
import json, os, sys
from pathlib import Path
sys.path.insert(0, os.path.join(sys.argv[1], 'engine'))
from fire_engine.claude_theme_sync import ClaudeThemeSync, parse_claude_version, valid_target
home, steps = Path(sys.argv[2]), json.loads(sys.stdin.read())
version = [None]
keeper = ClaudeThemeSync(home / 'OWNER', env={'HOME': str(home), 'PATH': ''}, probe=lambda: version[0], timers=False)
for step in steps:
    if step['op'] == 'settings':
        f = home / '.claude' / 'settings.json'
        if step['value'] is None: f.unlink(missing_ok=True)
        else: f.write_text(json.dumps(step['value'], indent=2) + '\\n')
    elif step['op'] == 'version':
        version[0] = parse_claude_version(step['value']); keeper._probed = None
    else:
        keeper.sync_folders(valid_target(step['target']))
    def read(p): return p.read_text() if p.exists() else None
    print(json.dumps({'settings': read(home/'.claude'/'settings.json'), 'backup': read(home/'.claude'/'settings.json.bak'),
                      'theme': read(home/'.claude'/'themes'/'fire.json'), 'record': read(home/'OWNER'/'claude-theme-sync.json')}), flush=True)
`

function runFire(steps: Step[]): Record<string, unknown>[] {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-claude-theme-'))
  fs.mkdirSync(path.join(home, '.claude'))
  fs.mkdirSync(path.join(home, 'OWNER'))
  try {
    const done = spawnSync(PYTHON, ['-c', PORT_DRIVER, REPO, home], { input: JSON.stringify(steps), encoding: 'utf-8' })
    assert.equal(done.status, 0, done.stderr)
    const same = (text: string | null) => text?.replaceAll('custom:fire', 'custom:APP').replace('"name": "Fire"', '"name": "APP"') ?? null
    return done.stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => {
      const raw = JSON.parse(line)
      return { settings: same(raw.settings), backup: same(raw.backup), theme: same(raw.theme),
        record: raw.record && JSON.parse(raw.record.replaceAll(JSON.stringify(path.join(home, 'OWNER')), '"OWNER"').replaceAll(home, 'HOME')) }
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

const theme = (base: string) => ({ name: 'APP', base, overrides: { claude: '#d97757', text: '#d4d4d4' } })
const on = (base = 'dark'): Step => ({ op: 'sync', target: { enabled: true, theme: theme(base) } })
const off = (terminalBase = 'dark'): Step => ({ op: 'sync', target: { enabled: false, terminalBase } })
const scenarios: Record<string, Step[]> = {
  'takes Claude Code’s dark, then stops when the user picks another': [
    { op: 'version', value: '2.1.200 (Claude Code)' }, { op: 'settings', value: { theme: 'dark', model: 'opus' } },
    on(), on('light'), { op: 'settings', value: { theme: 'light', model: 'opus' } }, on(), off()],
  'no theme before: off removes the key and shows Claude Code’s dark': [
    { op: 'version', value: '2.1.119 (Claude Code)' }, { op: 'settings', value: null }, on(), off('light')],
  'auto before: off restores auto and shows the terminal’s base': [
    { op: 'version', value: '3.0.0 (Claude Code)' }, { op: 'settings', value: { theme: 'auto' } }, on(), off('light')],
  'a theme picked on purpose is never taken': [
    { op: 'version', value: '2.1.200 (Claude Code)' }, { op: 'settings', value: { theme: 'dark-daltonized' } }, on(), off()],
  'a Claude Code too old for custom themes is left alone': [
    { op: 'version', value: '2.1.100 (Claude Code)' }, { op: 'settings', value: { theme: 'dark' } }, on(), off()],
  'not Claude Code’s version line': [
    { op: 'version', value: '10.2.0' }, { op: 'settings', value: { theme: 'dark' } }, on()]
}

for (const [name, steps] of Object.entries(scenarios)) {
  test(`Claude Code theme files: Fire’s engine does what Orca’s sync does — ${name}`, async () => {
    // Orca's probe answers the version line as Orca parses it (parseClaudeCliVersionOutput) only in Fire's port; Orca's
    // shim gets the bare version Orca's probe would have parsed.
    const orcaSteps = steps.map((step) => (step.op === 'version'
      ? { ...step, value: /(\d+\.\d+\.\d+)[ \t]+\(Claude Code\)/i.exec(step.value ?? '')?.[1] ?? null } : step))
    const orca = await runOrca(orcaSteps as Step[])
    const port = runFire(steps)
    assert.equal(port.length, orca.length)
    orca.forEach((expected, index) => assert.deepEqual(port[index], expected, `after step ${index}: ${JSON.stringify(steps[index])}`))
  })
}

test('stand-down: with Orca’s record present and Fire holding the theme, Orca’s own check reads it as the user’s pick', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-claude-standdown-'))
  const saved = process.env.HOME
  process.env.HOME = home
  try {
    const claude = path.join(home, '.claude')
    fs.mkdirSync(claude)
    fs.mkdirSync(path.join(home, '.orca'))
    // Orca took Claude Code's dark earlier; the user went back to dark; Fire's sync then selected its own theme.
    fs.writeFileSync(path.join(home, '.orca', 'claude-theme-sync.json'),
      `${JSON.stringify({ [claude]: { owner: 'orca-profile', previousTheme: 'dark' } }, null, 2)}\n`)
    fs.writeFileSync(path.join(claude, 'settings.json'), `${JSON.stringify({ theme: 'custom:fire' }, null, 2)}\n`)
    setProbedClaudeCliVersion('2.1.200')
    await syncClaudeCodeThemeConfigDirs({ enabled: true, theme: { name: 'Orca', base: 'dark', overrides: {} } }, 'orca-profile')
    const record = JSON.parse(fs.readFileSync(path.join(home, '.orca', 'claude-theme-sync.json'), 'utf-8'))
    assert.deepEqual(record[claude], { owner: 'orca-profile', previousTheme: 'dark', userChangedTheme: true })
    assert.equal(JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf-8')).theme, 'custom:fire')
    // Without a record of its own, Orca never takes Fire's theme either (only dark, light and auto are replaceable).
    fs.rmSync(path.join(home, '.orca', 'claude-theme-sync.json'))
    await syncClaudeCodeThemeConfigDirs({ enabled: true, theme: { name: 'Orca', base: 'dark', overrides: {} } }, 'orca-profile')
    assert.equal(JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf-8')).theme, 'custom:fire')
    assert.equal(fs.existsSync(path.join(home, '.orca', 'claude-theme-sync.json')), false)
  } finally {
    process.env.HOME = saved
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('stand-down: Fire’s engine never takes the theme Orca’s sync holds, and never writes ~/.orca', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-claude-standdown-'))
  try {
    const claude = path.join(home, '.claude')
    fs.mkdirSync(claude)
    fs.mkdirSync(path.join(home, 'OWNER'))
    fs.writeFileSync(path.join(claude, 'settings.json'), `${JSON.stringify({ theme: 'custom:orca' }, null, 2)}\n`)
    const done = spawnSync(PYTHON, ['-c', PORT_DRIVER, REPO, home], {
      input: JSON.stringify([{ op: 'version', value: '2.1.200 (Claude Code)' }, on()]), encoding: 'utf-8' })
    assert.equal(done.status, 0, done.stderr)
    assert.equal(JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf-8')).theme, 'custom:orca')
    assert.equal(fs.existsSync(path.join(home, 'OWNER', 'claude-theme-sync.json')), false)
    assert.equal(fs.existsSync(path.join(home, '.orca')), false)
    assert.equal(fs.existsSync(path.join(claude, 'themes', 'fire.json')), true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
