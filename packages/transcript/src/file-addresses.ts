// How an agent's words write a file's address in a link or picture: with a space in it, or as a Windows path. Markdown takes
// the first for text and drops the second's backslashes; the underscores of a path in the words it takes for bold. For every message of every app (the transcript's host and a closed
// chat's preview), never for a file in the viewer, which reads as it does everywhere else.
import type { MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import { remarkSpacedFileDestinations } from './orca/shared/remark-spaced-file-destinations.ts';
import { remarkPathUnderscores } from './remark-path-underscores.ts';
import { remarkWindowsPaths } from './orca/shared/remark-windows-paths.ts';

export const FILE_ADDRESSES: NonNullable<MarkdownViewHost['remarkPlugins']> = [remarkSpacedFileDestinations, remarkWindowsPaths, remarkPathUnderscores];
