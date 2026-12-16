'use client';

import { useState } from 'react';
import type { AgentEndpoint, Artifact } from "./types";
import { resolveArtifactUrl } from "./artifact-url";
import { FloatingSurface } from '../web-ui';
import { DiffView } from './DiffView';
import { TerminalView } from './TerminalView';

type Props = {
  artifacts: Artifact[];
  /** The agent that produced these — needed to resolve artifact: handles. */
  endpoint: AgentEndpoint | null;
};

/** An image artifact, or a `file` artifact whose mime is an image (defensive
 * promotion in case Babel mislanes it). Normalized so the card renders one way. */
type ImageLike = {
  mimeType: string;
  data?: string;
  uri?: string;
  alt?: string;
  name?: string;
  path?: string;
  size?: number;
};

function imageSrc(a: ImageLike, endpoint: AgentEndpoint | null): string | null {
  if (a.data) return `data:${a.mimeType};base64,${a.data}`;
  if (a.uri) return endpoint ? resolveArtifactUrl(a.uri, endpoint) : a.uri;
  return null;
}

/** A clean download URL: artifact handles route through the proxy with the
 * attachment flag + filename so the browser saves rather than navigates. Data
 * URLs and http(s) pass through (browser handles the download attr itself). */
function downloadHref(a: ImageLike, endpoint: AgentEndpoint | null): string | null {
  if (a.data) return `data:${a.mimeType};base64,${a.data}`;
  if (a.uri && a.uri.startsWith('artifact:') && endpoint) {
    const handle = a.uri.slice('artifact:'.length);
    const params = new URLSearchParams({ endpoint, handle, dl: '1' });
    if (a.name) params.set('name', a.name);
    return `/api/artifact?${params.toString()}`;
  }
  if (a.uri) return a.uri;
  return null;
}

function formatBytes(n?: number): string {
  if (n === undefined) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function basename(p?: string): string | undefined {
  if (!p) return undefined;
  const parts = p.split(/[/\\]/);
  return parts[parts.length - 1] || undefined;
}

const EYEBROW = 'font-display text-label uppercase tracking-widest text-[var(--text-tertiary)] mb-1';
const META = 'font-mono text-mono-md text-[var(--text-tertiary)]';
const CTRL =
  'rounded-sm border border-[var(--border)] bg-[var(--surface-card)] px-2 py-1 font-display text-label uppercase tracking-widest text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]';

/**
 * A stable render identity per artifact. POSITION IS NOT IDENTITY.
 *
 * These rows own real sub-state — an expanded terminal, a collapsed diff, a
 * copied-link flash, the lightbox the parent opens for one image. Keying them
 * by array index says "the third thing is the third thing", so the moment a
 * durable reconcile restates the list with one more artifact in front, React
 * hands the third slot's mounted instance to a different artifact and every one
 * of those states silently reattaches to the wrong row.
 *
 * The key is the artifact's OWN handle — the thing it is addressed by — with an
 * ordinal only where two artifacts genuinely share one. Never its content: a
 * key derived from output length would re-key a terminal whenever the engine
 * restated it slightly, which is the same reset by a longer road.
 */
export function artifactRenderKeys(artifacts: readonly Artifact[]): string[] {
  const used = new Map<string, number>();
  return artifacts.map((a) => {
    const handle =
      ('uri' in a && a.uri) ||
      ('path' in a && a.path) ||
      ('name' in a && a.name) ||
      ('title' in a && a.title) ||
      '';
    const base = `${a.kind}:${handle}`;
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    return seen === 0 ? base : `${base}#${seen}`;
  });
}

export function TurnArtifacts({ artifacts, endpoint }: Props) {
  const [lightbox, setLightbox] = useState<{ src: string; img: ImageLike } | null>(null);

  if (artifacts.length === 0) return null;

  const keys = artifactRenderKeys(artifacts);

  return (
    <div className="mt-3 space-y-3">
      {artifacts.map((a, i) => {
        // Defensive promotion: a `file` whose mime is an image renders as an
        // image card even if Babel laned it as a file.
        if (a.kind === 'file' && a.mimeType?.startsWith('image/')) {
          const img: ImageLike = {
            mimeType: a.mimeType,
            uri: a.uri,
            name: a.name ?? a.title,
            path: a.path,
            size: a.size,
          };
          return (
            <ImageCard
              key={keys[i]}
              img={img}
              endpoint={endpoint}
              onOpen={(src) => setLightbox({ src, img })}
            />
          );
        }

        switch (a.kind) {
          case 'image':
            return (
              <ImageCard
                key={keys[i]}
                img={a}
                endpoint={endpoint}
                onOpen={(src) => setLightbox({ src, img: a })}
              />
            );
          case 'diff':
            return <DiffView key={keys[i]} path={a.path} oldText={a.oldText} newText={a.newText} />;
          case 'terminal':
            return (
              <TerminalView
                key={keys[i]}
                output={a.output}
                exitCode={a.exitCode}
                truncated={a.truncated}
              />
            );
          case 'file':
            return <FileCard key={keys[i]} file={a} endpoint={endpoint} />;
        }
      })}

      {lightbox && (
        <Lightbox
          src={lightbox.src}
          img={lightbox.img}
          endpoint={endpoint}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}

// ----- image card -----

function ImageCard({
  img,
  endpoint,
  onOpen,
}: {
  img: ImageLike;
  endpoint: AgentEndpoint | null;
  onOpen: (src: string) => void;
}) {
  const src = imageSrc(img, endpoint);
  if (!src) return null;
  const link = img.uri ? (endpoint ? resolveArtifactUrl(img.uri, endpoint) : img.uri) : null;
  const dl = downloadHref(img, endpoint);
  const label = img.name ?? basename(img.path) ?? img.alt ?? 'image';
  const meta = [img.mimeType, formatBytes(img.size)].filter(Boolean).join(' · ');

  return (
    <figure className="overflow-hidden rounded-sm border border-[var(--border)] bg-[var(--surface-card)]">
      <button
        type="button"
        onClick={() => onOpen(src)}
        className="block w-full cursor-zoom-in"
        aria-label={`Open ${label} larger`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={img.alt ?? label} className="block max-h-[420px] w-auto max-w-full" />
      </button>
      <figcaption className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-body text-body-sm text-[var(--text-primary)]" title={img.path ?? label}>
          {label}
        </span>
        {meta && <span className={META}>{meta}</span>}
        <ArtifactControls link={link} path={img.path} downloadHref={dl} downloadName={label} saveLabel="Save image" />
      </figcaption>
    </figure>
  );
}

// ----- file card (non-image) -----

function FileCard({
  file,
  endpoint,
}: {
  file: Extract<Artifact, { kind: 'file' }>;
  endpoint: AgentEndpoint | null;
}) {
  const link = endpoint ? resolveArtifactUrl(file.uri, endpoint) : file.uri;
  const dl = downloadHref(
    { mimeType: file.mimeType ?? 'application/octet-stream', uri: file.uri, name: file.name },
    endpoint,
  );
  const label = file.title ?? file.name ?? basename(file.path) ?? file.uri;
  const meta = [file.mimeType, formatBytes(file.size)].filter(Boolean).join(' · ');
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-sm border border-[var(--border)] bg-[var(--surface-card)] px-3 py-2">
      <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">file</span>
      <span className="min-w-0 flex-1 truncate font-body text-body-sm text-[var(--text-primary)]" title={file.path ?? label}>
        {label}
      </span>
      {meta && <span className={META}>{meta}</span>}
      <ArtifactControls link={link} path={file.path} downloadHref={dl} downloadName={label} saveLabel="Download file" />
    </div>
  );
}

// ----- shared controls: Save/Download, Copy link, Copy path -----

function ArtifactControls({
  link,
  path,
  downloadHref,
  downloadName,
  saveLabel,
}: {
  link: string | null;
  path?: string;
  downloadHref: string | null;
  downloadName: string;
  saveLabel: string;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {downloadHref && (
        <a
          href={downloadHref}
          download={downloadName}
          target="_blank"
          rel="noopener noreferrer"
          className={CTRL}
          onClick={(e) => e.stopPropagation()}
        >
          {saveLabel}
        </a>
      )}
      <CopyButton label="Copy link" value={link} absoluteHint />
      {/* Copy path is required — uses the source filesystem path Babel carries. */}
      <CopyButton label="Copy path" value={path ?? null} />
    </span>
  );
}

function CopyButton({
  label,
  value,
  absoluteHint,
}: {
  label: string;
  value: string | null;
  /** A proxied link is same-origin-relative; absolutize for a usable copy. */
  absoluteHint?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  const resolve = () => {
    if (absoluteHint && value.startsWith('/') && typeof window !== 'undefined') {
      return `${window.location.origin}${value}`;
    }
    return value;
  };
  return (
    <button
      type="button"
      className={CTRL}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard
          .writeText(resolve())
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          })
          .catch(() => {});
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

// ----- lightbox -----

function Lightbox({
  src,
  img,
  endpoint,
  onClose,
}: {
  src: string;
  img: ImageLike;
  endpoint: AgentEndpoint | null;
  onClose: () => void;
}) {
  const link = img.uri ? (endpoint ? resolveArtifactUrl(img.uri, endpoint) : img.uri) : null;
  const dl = downloadHref(img, endpoint);
  const label = img.name ?? basename(img.path) ?? img.alt ?? 'image';
  const meta = [img.mimeType, formatBytes(img.size)].filter(Boolean).join(' · ');

  return (
    <FloatingSurface
      surfaceId="artifact-image"
      title={`Image · ${label}`}
      initialSize={{ width: 960, height: 760 }}
      constraints={{ minWidth: 420, minHeight: 360, maxWidth: 1600, maxHeight: 1200 }}
      onDismiss={onClose}
      bodyClassName="overflow-hidden"
    >
      <figure className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface-card)]">
        <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--background)] p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={img.alt ?? label} className="max-h-full max-w-full object-contain" />
        </div>
        <figcaption className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5">
          <span className="min-w-0 flex-1 truncate font-body text-body-sm text-[var(--text-primary)]" title={img.path ?? label}>
            {label}
          </span>
          {meta && <span className={META}>{meta}</span>}
          <ArtifactControls link={link} path={img.path} downloadHref={dl} downloadName={label} saveLabel="Save image" />
        </figcaption>
      </figure>
    </FloatingSurface>
  );
}
