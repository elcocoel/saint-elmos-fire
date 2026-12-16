// Lifted from: orca src/shared/automations/scheduling/automation-schedule-canonical-form.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
/** The form parsed, sent and stored: RRULE keywords are case-insensitive ASCII (RFC 5545 §3.3.10), and older parsers match only uppercase. */
export function canonicalAutomationSchedule(schedule: string): string {
  return schedule.includes('=')
    ? schedule.replace(/[a-z]+/g, (text) => text.toUpperCase())
    : schedule
}
