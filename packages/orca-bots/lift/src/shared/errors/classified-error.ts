// Lifted from: orca src/shared/errors/classified-error.ts @ v1.4.315 (6aa3a2aeef65)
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
