// What the agent gets of a picked thing: Orca's own check of what a page said (its limits, and no secrets), then Orca's words.
import { clampGrabPayload } from '../lift/src/main/browser/element-grab/browser-grab-payload'
import { formatSingleGrabPayloadAsText } from '../lift/src/shared/browser/annotations/browser-element-clipboard'

export function note(raw: unknown): string | null {
  const payload = clampGrabPayload(raw)
  return payload && formatSingleGrabPayloadAsText(payload)
}
