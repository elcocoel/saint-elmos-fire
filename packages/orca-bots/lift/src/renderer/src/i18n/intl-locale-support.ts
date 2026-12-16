// Lifted from: orca src/renderer/src/i18n/intl-locale-support.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import { DEFAULT_LOCALE } from './supported-languages'

export function supportedIntlLocale(
  locale: string,
  intl: { supportedLocalesOf(locale: string): string[] }
): string {
  try {
    // An unsupported tag would silently use the runtime locale; explicitly fall back to the default.
    return intl.supportedLocalesOf(locale)[0] ?? DEFAULT_LOCALE
  } catch {
    return DEFAULT_LOCALE
  }
}
