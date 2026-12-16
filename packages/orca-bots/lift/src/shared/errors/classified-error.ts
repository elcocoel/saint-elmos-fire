// Lifted from: orca src/shared/errors/classified-error.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export type ClassifiedError = {
  type:
    | 'permission_denied'
    | 'not_found'
    | 'issues_disabled'
    | 'validation_error'
    | 'rate_limited'
    | 'network_error'
    | 'unknown'
  message: string
  /** Copy code for `message`; older hosts omit it. */
  code?: string
  /** Verbatim gh/glab text embedded in `message`. */
  detail?: string
}
