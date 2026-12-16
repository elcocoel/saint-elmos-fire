// Lifted from: orca src/shared/workspace-session/workspace-session-tab-type-schema.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const tabContentTypeSchema = lazyZodSchema(() =>
  z.enum([
    'terminal',
    'editor',
    'diff',
    'conflict-review',
    'check-details',
    'git-graph',
    'pull-request',
    'agent-session',
    'browser',
    'simulator',
    'room'
  ])
)

export const workspaceVisibleTabTypeSchema = lazyZodSchema(() =>
  z.enum(['terminal', 'editor', 'agent-session', 'browser', 'simulator'])
)
