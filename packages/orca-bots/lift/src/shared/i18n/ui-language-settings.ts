// Lifted from: orca src/shared/i18n/ui-language-settings.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { UiLanguage } from './ui-language'

export type UiLanguageSettings = {
  uiLanguage: UiLanguage
  uiLanguageBeforePlugin?: UiLanguage | null
  languagePackSuggestionShown?: boolean
  uiLanguagePortugueseMigrationApplied?: boolean
}
