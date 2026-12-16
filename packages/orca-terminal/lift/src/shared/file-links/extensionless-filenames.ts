// Lifted from: orca src/shared/file-links/extensionless-filenames.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
const EXTENSIONLESS_FILENAMES = new Set([
  'Makefile',
  'makefile',
  'GNUmakefile',
  'Dockerfile',
  'Containerfile',
  'justfile',
  'Justfile',
  'Rakefile',
  'Gemfile',
  'Procfile',
  'LICENSE',
  'README',
  'CHANGELOG',
  'AUTHORS',
  'NOTICE',
  'CONTRIBUTING'
])

export function isKnownExtensionlessFilename(name: string): boolean {
  return EXTENSIONLESS_FILENAMES.has(name)
}
