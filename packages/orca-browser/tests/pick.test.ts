// The engine's own file, run as the engine runs it: one expression. What needs a real page (the picking itself) is tried in
// Chromium; here, that Orca's note comes out of it in the form the transcript knows it by (withoutPointedNotes).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../../../engine/fire_engine/browser/orca_pick.js', import.meta.url), 'utf8')

test('the picker is one expression, and its note begins as the transcript looks for it', () => {
  const pick = vm.runInNewContext(`(${source}\n)`, { URL, document: {}, window: {} })
  assert.deepEqual(Object.keys(pick).sort(), ['extract', 'frame', 'hit', 'note', 'react', 'rect'])
  const box = { x: 1, y: 2, width: 30, height: 40 }
  const note: string = pick.note({
    page: { sanitizedUrl: 'https://a.test/b?token=secret', title: 'A', viewportWidth: 9, viewportHeight: 9, scrollX: 0, scrollY: 0, devicePixelRatio: 2, capturedAt: 'now' },
    target: { tagName: 'button', selector: 'button.buy', elementPath: 'body > button', fullPath: 'body > button', textSnippet: 'Buy', htmlSnippet: '<button>Buy</button>',
      attributes: {}, accessibility: { role: 'button', accessibleName: 'Buy', ariaLabel: null, ariaLabelledBy: null },
      rectViewport: box, rectPage: box, computedStyles: {} },
    nearbyText: [], ancestorPath: ['body'], screenshot: null
  })
  assert.match(note, /^Attached browser context from https:\/\/a\.test\/b[^\n]*\n\nSelected element:\nbutton\n/)
  assert.ok(!note.includes('secret'))
})
