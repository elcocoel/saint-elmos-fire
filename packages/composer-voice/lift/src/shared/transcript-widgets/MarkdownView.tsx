// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications (was a G file, Fire's generated copy of Saint Elmo's shared widget):
//   1. A host hook, `MarkdownViewHostContext`: a host above any MarkdownView may add remark and rehype plugins
//      (after Fire's own), components (over Fire's, e.g. an `img` or `a` renderer) and a `urlTransform` (in place of
//      react-markdown's default). Fire's transcript draws Orca's markdown images through it (A8); file
//      handling's F3 adds Orca's file links through the same hook (one lifted edit, shared).
//      The caller's own `resolveLink` / `onLinkClick` still win over a host's `a`. Without a host the output is
//      exactly Fire's.
//   2. Prices are not math (9 Dec): with single-dollar math on, "$5 and then $10" drew "5 and then" as an italic
//      formula. An inline formula that starts with a digit is put back as the text it was written as (`pricesAreText`);
//      `$x^2$` and `$$…$$` are still math. A `$` in a command is a character (31 Dec, `dollarsAreText` in
//      @elmo/composer-voice/markdown-blocks): a formula has no space inside its dollars and no digit after them.
//   3. Wrap (9 Dec): a code block's header has a Wrap toggle beside Copy, in Copy's look. Off, a long line scrolls
//      in the block's own box (as before); on, it wraps at the box's edge. Each block keeps its own choice. A phone
//      (`html[data-phone]`, side-pane's phone.ts) starts wrapped, a wider screen starts scrolling.
//   4. Speed (10 Dec, performance fix 1): the view is memoised on its text, and its plugin lists and components are
//      made once (per host), so an unchanged message is not parsed again when its transcript draws. A `growing`
//      message (SpeakerTurn passes a reply that is still streaming) is drawn in blocks, Orca's way
//      (@elmo/composer-voice/markdown-blocks): when its text grows only the last blocks are parsed again, and each
//      unchanged block keeps its drawing and its state (a code block's Wrap and Copy). Its newest text is drawn at most
//      once a frame. Blocks are joined by the line break the whole message puts between them, so the page is the
//      same as drawing it whole. Without `growing` a message is drawn whole, as before.
//   5. Code takes the theme's colours (@elmo/composer-voice/code-colours.css) in place of highlight.js's github.css.
//   6. Bold is bold (29 Dec): `**…**` was drawn in medium, lighter than the heading it stood in.
//   7. A table's cells keep the side its columns ask for (`:--`, `:-:`, `--:`), heads too.
//   8. A note (`> [!WARNING]`, NOTE, TIP, IMPORTANT, CAUTION, as GitHub reads it: the mark alone on the quote's first
//      line) is the quote with the word as its label and an icon, not the raw mark.
//   9. A mermaid block is drawn by the host's `diagram`, where it has one (Fire's transcript, once a reply is complete),
//      as a picture, without the block's bar. Asked for its source it is the block again, with Source to go back.
//  10. A numbered list starts at the number the app wrote: after a diagram or a picture it goes on with 3, not 1 again.
'use client';

import { createContext, Fragment, memo, useContext, useEffect, useMemo, useState, type ComponentType, type ReactNode, type MouseEventHandler } from 'react';
import { Info, Lightbulb, Star, Warning, WarningCircle, type Icon } from '@phosphor-icons/react';
import ReactMarkdown, { type Components, type Options, type UrlTransform } from 'react-markdown';
import { dollarsAreText, splitMarkdown, type MarkdownBlock, type MarkdownSplit } from '@elmo/composer-voice/markdown-blocks';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';
import 'katex/dist/katex.min.css';
import '@elmo/composer-voice/code-colours.css';

/**
 * The one markdown renderer — Phase B global component. Every surface that
 * shows brain prose (transcript turns, board rows, future panels) renders
 * through THIS, so look/feel/behavior is identical for every brain.
 *
 * GFM (tables, strikethrough, task lists), syntax-highlighted code with a
 * copy affordance and language tag, KaTeX math. Streaming-safe: a growing
 * message is parsed again from its last blocks; no internal state depends on completeness.
 * Brand: Syne prose, mono only inside code, ost accents surgical.
 */

function flattenText(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(flattenText).join('');
  if (children && typeof children === 'object' && 'props' in children) {
    return flattenText((children as { props: { children?: ReactNode } }).props.children);
  }
  return '';
}

// Fire (modification 3): the header's two buttons share Copy's look; Wrap, when on, keeps Copy's hover look.
const HEADER_BUTTON = 'rounded-sm border border-[var(--border)] bg-[var(--surface-card)] px-2 py-0.5 font-display text-label uppercase tracking-widest text-[var(--text-secondary)] opacity-[var(--opacity-hidden)] transition-all hover:border-[var(--accent)] hover:text-[var(--text-primary)] group-hover:opacity-[var(--opacity-visible)]';
const PRESSED = 'aria-pressed:border-[var(--accent)] aria-pressed:text-[var(--text-primary)]';
const PHONE_PRESSED = '[html[data-phone]_&]:border-[var(--accent)] [html[data-phone]_&]:text-[var(--text-primary)]';
const WRAPPED = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
const PHONE_WRAPPED = '[html[data-phone]_&]:whitespace-pre-wrap [html[data-phone]_&]:[overflow-wrap:anywhere]';

function CodeBlock({ children, className }: { children?: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState<boolean | null>(null); // Fire (modification 3): null is the screen's default
  const language = /language-([\w+-]+)/.exec(className ?? '')?.[1];
  const raw = flattenText(children);
  const host = useContext(MarkdownViewHostContext);
  const Diagram = language?.toLowerCase() === 'mermaid' ? host?.diagram : undefined; // Fire (modification 9)
  const [source, setSource] = useState(false);
  const block = (
    <div data-code-block="" className="group relative my-3 overflow-hidden rounded-sm border border-[var(--border)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-1">
        <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
          {language ?? 'code'}
        </span>
        <span className="flex items-center gap-1">
        <button
          type="button"
          aria-pressed={wrap ?? undefined}
          className={`${HEADER_BUTTON} ${wrap === null ? PHONE_PRESSED : PRESSED}`}
          onClick={(event) => {
            // The block's state now: chosen, or the screen's default (a phone wraps), read from the drawn box.
            const box = event.currentTarget.closest('[data-code-block]')?.querySelector('pre');
            const now = wrap ?? (box ? getComputedStyle(box).whiteSpace === 'pre-wrap' : false);
            setWrap(!now);
          }}
        >
          Wrap
        </button>
        {Diagram && source ? (
          <button type="button" aria-pressed className={`${HEADER_BUTTON} ${PRESSED}`} onClick={() => setSource(false)}>
            Source
          </button>
        ) : null}
        <button
          type="button"
          className={HEADER_BUTTON}
          onClick={() => {
            void navigator.clipboard.writeText(raw).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            }).catch(() => {});
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        </span>
      </div>
      <pre className={`${wrap === true ? WRAPPED : wrap === false ? 'overflow-x-auto' : `overflow-x-auto ${PHONE_WRAPPED}`} bg-[var(--background)] p-3 font-mono text-mono-sm leading-relaxed`}>
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
  return Diagram && !source ? <Diagram source={raw} code={block} onSource={() => setSource(true)} /> : block;
}

// Fire (modification 8): the five notes, by their mark.
const NOTES: Record<string, Icon> = { Note: Info, Tip: Lightbulb, Important: Star, Warning, Caution: WarningCircle };

const MD_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="mb-3 font-body text-body-md leading-relaxed text-[var(--text-primary)] last:mb-0">{children}</p>
  ),
  strong: ({ children }) => <strong className="font-bold text-[var(--text-primary)]">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  a: ({ children, href }) => {
    const isExternal = typeof href === 'string' && /^https?:\/\//i.test(href);
    return (
      <a
        href={href}
        target={isExternal ? '_blank' : undefined}
        rel={isExternal ? 'noopener noreferrer' : undefined}
        className="text-[var(--text-primary)] underline decoration-[var(--text-tertiary)] underline-offset-2 transition-colors hover:decoration-[var(--text-primary)]"
      >
        {children}
      </a>
    );
  },
  h1: ({ children, id }) => (
    <h3 id={id} tabIndex={id ? -1 : undefined} data-markdown-heading={id ? 'h1' : undefined} className="mb-2 mt-5 font-display text-heading-md font-semibold uppercase tracking-wide text-[var(--text-primary)] first:mt-0">{children}</h3>
  ),
  h2: ({ children, id }) => (
    <h4 id={id} tabIndex={id ? -1 : undefined} data-markdown-heading={id ? 'h2' : undefined} className="mb-2 mt-4 font-display text-heading-sm font-semibold uppercase tracking-wide text-[var(--text-primary)] first:mt-0">{children}</h4>
  ),
  h3: ({ children, id }) => (
    <h5 id={id} tabIndex={id ? -1 : undefined} data-markdown-heading={id ? 'h3' : undefined} className="mb-1.5 mt-4 font-display text-heading-sm font-semibold uppercase tracking-wider text-[var(--text-primary)] first:mt-0">{children}</h5>
  ),
  ul: ({ children }) => (
    <ul className="mb-3 list-outside list-disc space-y-1 pl-5 font-body text-body-md leading-relaxed text-[var(--text-primary)] marker:text-[var(--text-tertiary)]">
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="mb-3 list-outside list-decimal space-y-1 pl-5 font-body text-body-md leading-relaxed text-[var(--text-primary)] marker:text-[var(--text-tertiary)]">
      {children}
    </ol>
  ),
  li: ({ children }) => <li>{children}</li>,
  blockquote: ({ children, node }) => {
    const note = node?.properties.dataNote;
    const NoteIcon = typeof note === 'string' ? NOTES[note] : undefined;
    return (
      <blockquote className="my-3 border-l-2 border-[var(--accent)] pl-4 italic text-[var(--text-primary)]">
        {NoteIcon ? (
          <p className="mb-1 flex items-center gap-1 font-display text-label uppercase not-italic tracking-widest text-[var(--text-secondary)]">
            <NoteIcon aria-hidden="true" className="h-[var(--icon-menu)] w-[var(--icon-menu)]" />
            {note as string}
          </p>
        ) : null}
        {children}
      </blockquote>
    );
  },
  hr: () => <hr className="my-4 border-[var(--border)]" />,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-sm border border-[var(--border)]">
      <table className="w-full border-collapse bg-[var(--surface-card)] font-body text-body-sm leading-snug">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-[var(--surface-muted)]">{children}</thead>,
  th: ({ children, style }) => (
    <th style={style} className="border-b border-[var(--border)] px-3 py-1.5 text-left font-display text-label uppercase tracking-widest text-[var(--text-secondary)]">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b border-[var(--border-subtle)] px-3 py-1.5 align-top text-[var(--text-primary)]">
      {children}
    </td>
  ),
  pre: ({ children }) => {
    // The fenced block's <code> carries the language class; render the whole
    // thing through CodeBlock (header, language tag, copy).
    const child = Array.isArray(children) ? children[0] : children;
    if (
      child &&
      typeof child === 'object' &&
      'props' in child
    ) {
      const props = (child as { props: { className?: string; children?: ReactNode } }).props;
      return <CodeBlock className={props.className}>{props.children}</CodeBlock>;
    }
    return <CodeBlock>{children}</CodeBlock>;
  },
  code: ({ children, className }) => {
    const isFenced = typeof className === 'string' && className.includes('language-');
    const isMultiline = flattenText(children).includes('\n');
    if (isFenced || isMultiline) {
      return <code className={className}>{children}</code>;
    }
    return (
      <code className="rounded-sm bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-mono-md text-[var(--text-primary)]">
        {children}
      </code>
    );
  },
};

/** Fire (modification 1): what a host adds to every MarkdownView under it. While a message grows (modification 4),
 *  its plugins run on each of its blocks. */
export type MarkdownViewHost = {
  remarkPlugins?: Options['remarkPlugins'];
  rehypePlugins?: Options['rehypePlugins'];
  components?: Components;
  urlTransform?: UrlTransform;
  /** Fire (modification 9): draws a mermaid block. */
  diagram?: ComponentType<MarkdownDiagramProps>;
};

/** Fire (modification 9): a diagram's source; `code` is its code block, shown while (or when) it can't be drawn;
 *  `onSource` shows that block in the diagram's place. */
export type MarkdownDiagramProps = { source: string; code: ReactNode; onSource: () => void };

export const MarkdownViewHostContext = createContext<MarkdownViewHost | null>(null);

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: { hProperties?: Record<string, string> }; position?: { start: { offset?: number }; end: { offset?: number } } };

/** Fire (modification 2): an inline formula that starts with a digit was two prices ("$5 and then $10"): its text again. */
function pricesAreText() {
  return (tree: MdNode, file: { value?: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : String(file.value ?? '');
    const walk = (node: MdNode) => {
      node.children?.forEach((child, index) => {
        if (child.type === 'inlineMath' && /^\s*\d/.test(child.value ?? '')) {
          const { start, end } = child.position ?? { start: {}, end: {} };
          const written = start.offset !== undefined && end.offset !== undefined ? source.slice(start.offset, end.offset) : `$${child.value}$`;
          node.children![index] = { type: 'text', value: written };
        } else {
          walk(child);
        }
      });
    };
    walk(tree);
  };
}

/** Fire (modification 8): a quote whose first line is a note's mark alone carries the note, and loses the mark. */
function notesInQuotes() {
  const walk = (node: MdNode) => node.children?.forEach((child) => {
    walk(child);
    const first = child.type === 'blockquote' ? child.children?.[0] : undefined;
    const words = first?.type === 'paragraph' ? first.children?.[0] : undefined;
    const mark = words?.type === 'text' ? /^\[!(note|tip|important|warning|caution)\][ \t]*(\r?\n|$)/i.exec(words.value ?? '') : null;
    if (!mark || !first?.children || !words) return;
    if (!mark[2] && first.children.length > 1) { // the text ends at the mark: only a line break may follow it
      if (first.children[1].type !== 'break') return;
      first.children.splice(1, 1);
    }
    words.value = words.value!.slice(mark[0].length);
    if (!words.value) first.children.shift();
    if (!first.children.length) child.children!.shift();
    child.data = { ...child.data, hProperties: { dataNote: mark[1][0].toUpperCase() + mark[1].slice(1).toLowerCase() } };
  });
  return (tree: MdNode) => walk(tree);
}

// Fire (modification 4): the plugin lists and components, made once; a host's are added once per host.
type Plugins = NonNullable<Options['remarkPlugins']>;
const REMARK_PLUGINS: Plugins = [remarkGfm, remarkMath, dollarsAreText, pricesAreText, notesInQuotes];
const REHYPE_PLUGINS: Plugins = [[rehypeHighlight, { ignoreMissing: true }], rehypeKatex];

/** Fire (modification 4): one block of a message (or the whole message), parsed again only when its text changes. */
const MarkdownBlockView = memo(function MarkdownBlockView({ text, remarkPlugins, rehypePlugins, components, urlTransform }: {
  text: string;
  remarkPlugins: Plugins;
  rehypePlugins: Plugins;
  components: Components;
  urlTransform?: UrlTransform;
}) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={urlTransform}>
      {text}
    </ReactMarkdown>
  );
});

/** Fire (modification 4): a growing message's blocks, split again from its last blocks as it grows (Orca's `Eo`); a
 *  message that never grew is one block. */
function useMarkdownBlocks(source: string, growing: boolean): readonly MarkdownBlock[] {
  const [split, setSplit] = useState<MarkdownSplit | null>(null);
  const whole = useMemo(() => [{ start: 0, text: source }], [source]);
  if (!growing && split === null) return whole;
  if (split?.source === source) return split.blocks;
  const next = splitMarkdown(source, split);
  setSplit(next);
  return next.blocks;
}

/** Fire (modification 4): while a message grows, its newest text is drawn at most once a frame; otherwise at once. */
function useDrawnText(text: string, growing: boolean): string {
  const [drawn, setDrawn] = useState(text);
  const behind = growing && drawn !== text;
  useEffect(() => {
    if (!behind) return;
    if (typeof requestAnimationFrame !== 'function') {
      setDrawn(text);
      return;
    }
    const frame = requestAnimationFrame(() => setDrawn(text));
    return () => cancelAnimationFrame(frame);
  }, [behind, text]);
  return growing ? drawn : text;
}

export const MarkdownView = memo(function MarkdownView({ children, resolveLink, onLinkClick, anchorPrefix, growing = false }: {
  children: string;
  resolveLink?: (href: string) => string;
  onLinkClick?: MouseEventHandler<HTMLAnchorElement>;
  anchorPrefix?: string;
  /** Fire (modification 4): the text is still streaming in (it only grows); drawn in blocks. */
  growing?: boolean;
}) {
  const host = useContext(MarkdownViewHostContext);
  const hostRemark = host?.remarkPlugins;
  const hostRehype = host?.rehypePlugins;
  const hostComponents = host?.components;
  const remarkPlugins = useMemo<Plugins>(() => (hostRemark?.length ? [...REMARK_PLUGINS, ...hostRemark] : REMARK_PLUGINS), [hostRemark]);
  const rehypePlugins = useMemo<Plugins>(() => [
    ...REHYPE_PLUGINS,
    ...(anchorPrefix !== undefined ? [[rehypeSlug, { prefix: anchorPrefix }] as [typeof rehypeSlug, { prefix: string }]] : []),
    ...(hostRehype ?? []),
  ], [anchorPrefix, hostRehype]);
  const components = useMemo(() => {
    const made: Components = hostComponents ? { ...MD_COMPONENTS, ...hostComponents } : { ...MD_COMPONENTS };
    if (resolveLink || onLinkClick) made.a = ({ children, href }) => {
      const resolved = href ? (resolveLink?.(href) ?? href) : undefined;
      return <a href={resolved} onClick={onLinkClick}
        target={resolved && /^https?:\/\//i.test(resolved) ? '_blank' : undefined}
        rel="noopener noreferrer"
        className="text-[var(--text-primary)] underline decoration-[var(--text-tertiary)] underline-offset-2 transition-colors hover:decoration-[var(--text-primary)]">{children}</a>;
    };
    return made;
  }, [hostComponents, resolveLink, onLinkClick]);
  // Heading anchors are numbered across the whole message (rehype-slug), so a message with them is never split.
  const inBlocks = growing && anchorPrefix === undefined;
  const blocks = useMarkdownBlocks(useDrawnText(children, inBlocks), inBlocks);
  return (
    <>
      {blocks.map((block, index) => (
        <Fragment key={block.start}>
          {index > 0 ? '\n' : null}
          <MarkdownBlockView text={block.text} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={host?.urlTransform} />
        </Fragment>
      ))}
    </>
  );
});
