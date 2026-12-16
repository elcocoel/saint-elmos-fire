// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/FileTypeIcon.tsx and src/renderer/src/lib/
//   file-type-icons.ts (a file's icon by its exact name, then .env / Dockerfile / Makefile names, then its extension
//   with compound extensions first; a plain file otherwise)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Phosphor's file glyphs for Orca's lucide ones (Phosphor has a glyph per common
// language, so its own are used where it has them); Orca's plugin icon themes are left out (plugins). The rules and
// their order are Orca's.
import type { JSX } from 'react'
import {
  File, FileArchive, FileAudio, FileC, FileCSharp, FileCode, FileCpp, FileCss, FileCsv, FileDoc, FileHtml, FileImage,
  FileIni, FileJs, FileJsx, FileLock, FileMd, FilePdf, FilePpt, FilePy, FileRs, FileSql, FileSvg, FileText, FileTs,
  FileTsx, FileVideo, FileVue, FileXls, FileZip, type Icon,
} from '@phosphor-icons/react'

const COMPOUND_EXTENSIONS = ['tar.gz', 'tar.bz2', 'tar.xz', 'd.ts']

const BY_NAME: Record<string, Icon> = {
  'package.json': FileCode, 'package-lock.json': FileLock, 'yarn.lock': FileLock, 'pnpm-lock.yaml': FileLock,
  'cargo.lock': FileLock, 'readme.md': FileMd, license: FileText, 'license.md': FileText, '.gitignore': FileIni,
  '.gitattributes': FileIni, '.editorconfig': FileIni,
}

const BY_EXTENSION: Record<string, Icon> = {
  ts: FileTs, mts: FileTs, cts: FileTs, 'd.ts': FileTs, tsx: FileTsx, js: FileJs, mjs: FileJs, cjs: FileJs, jsx: FileJsx,
  py: FilePy, rs: FileRs, c: FileC, h: FileC, cpp: FileCpp, cc: FileCpp, cxx: FileCpp, hpp: FileCpp, cs: FileCSharp,
  css: FileCss, scss: FileCss, less: FileCss, html: FileHtml, htm: FileHtml, vue: FileVue, sql: FileSql, svg: FileSvg,
  md: FileMd, mdx: FileMd, markdown: FileMd, txt: FileText, log: FileText, rtf: FileText,
  json: FileCode, jsonc: FileCode, jsonl: FileCode, yaml: FileCode, yml: FileCode, toml: FileIni, ini: FileIni, cfg: FileIni,
  conf: FileIni, xml: FileCode, sh: FileCode, bash: FileCode, zsh: FileCode, fish: FileCode, go: FileCode, java: FileCode,
  kt: FileCode, swift: FileCode, rb: FileCode, php: FileCode, lua: FileCode, dart: FileCode, scala: FileCode,
  csv: FileCsv, tsv: FileCsv, xls: FileXls, xlsx: FileXls, doc: FileDoc, docx: FileDoc, ppt: FilePpt, pptx: FilePpt,
  pdf: FilePdf, png: FileImage, jpg: FileImage, jpeg: FileImage, gif: FileImage, webp: FileImage, bmp: FileImage,
  ico: FileImage, avif: FileImage, heic: FileImage, mp3: FileAudio, wav: FileAudio, m4a: FileAudio, aac: FileAudio,
  ogg: FileAudio, flac: FileAudio, opus: FileAudio, mp4: FileVideo, m4v: FileVideo, mov: FileVideo, webm: FileVideo,
  zip: FileZip, 'tar.gz': FileArchive, 'tar.bz2': FileArchive, 'tar.xz': FileArchive, tar: FileArchive, gz: FileArchive,
  tgz: FileArchive, '7z': FileArchive, rar: FileArchive,
}

function getFilename(filePath: string | undefined | null): string {
  if (!filePath) return ''
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath
}

function getExtension(filename: string): string {
  const lowerName = filename.toLowerCase()
  const compound = COMPOUND_EXTENSIONS.find((ext) => lowerName.endsWith(`.${ext}`))
  if (compound) return compound
  const lastDot = filename.lastIndexOf('.')
  if (lastDot <= 0 || lastDot === filename.length - 1) return ''
  return filename.slice(lastDot + 1).toLowerCase()
}

export function getFileTypeIcon(filePath: string | undefined | null): Icon {
  const filename = getFilename(filePath)
  if (!filename) return File
  const lowerName = filename.toLowerCase()
  if (Object.hasOwn(BY_NAME, lowerName)) return BY_NAME[lowerName]!
  if (lowerName === '.env' || lowerName.startsWith('.env.')) return FileLock
  if (lowerName === 'dockerfile' || lowerName.startsWith('dockerfile.')) return FileCode
  if (lowerName === 'makefile' || lowerName.startsWith('makefile.')) return FileCode
  const ext = getExtension(filename)
  return (Object.hasOwn(BY_EXTENSION, ext) ? BY_EXTENSION[ext] : undefined) ?? File
}

export function FileTypeIcon({ filePath, className }: { filePath: string; className?: string }): JSX.Element {
  const Glyph = getFileTypeIcon(filePath)
  return <Glyph aria-hidden className={className} />
}
