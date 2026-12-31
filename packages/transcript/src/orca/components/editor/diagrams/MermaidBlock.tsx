// Ported from stablyai/orca @ 4f816346 (v1.4.328):
//   src/renderer/src/components/editor/diagrams/MermaidBlock.tsx (a mermaid fence drawn, pressed to see it large)
//   src/renderer/src/components/editor/diagrams/mermaid-renderer.ts (the window's one renderer)
//   src/renderer/src/assets/mermaid-diagrams.css
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The code shows until the diagram is drawn, and stays when it can't be (Orca: the error over the code).
//   2. It stands in the words as a picture does (NativeChatMarkdownImage.tsx: its place, size, corners and hairline),
//      with nothing over it; the large view's toolbar has Source, which shows the code block in its place.
//   3. DOMPurify loads with the renderer, so a window without a diagram loads neither.
//   4. Pressed, it opens in the one large view every picture of a chat has (PanZoomImageDialog), as a picture does.
//   5. Orca's remembered sizes, view epochs and Find's source under the diagram are left out.
'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Code } from '@phosphor-icons/react';
import type { MarkdownDiagramProps } from '@/shared/transcript-widgets/MarkdownView';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import {
  createMermaidRendererStore,
  mermaidSvgHasAuthoredLabelColors,
  readableMermaidLabels,
  standaloneMermaidSvg,
} from '../../../shared/mermaid-diagram';
import '../../../native-chat-media.css';
import './mermaid-diagrams.css';

// Labels are measured in system faces, so nothing waits on web fonts.
const mermaidRenderer = createMermaidRendererStore(
  async () => {
    const [pele, purify] = await Promise.all([import('pele/lazy'), import('dompurify')]);
    return { pele, purify: purify.default };
  },
  async () => (await import('katex')).default,
);

type Drawn = { svg: string; width: number; height: number };

export default function MermaidBlock({ source, code, onSource }: MarkdownDiagramProps): React.JSX.Element {
  const content = source.trimEnd();
  // Pele IDs may only hold letters, digits, - and _.
  const idPrefix = `fire-mermaid-${useId().replace(/[^\w-]/g, '')}`;
  const read = () => mermaidRenderer.read(content);
  const renderer = useSyncExternalStore(mermaidRenderer.subscribe, read, read);
  useEffect(() => {
    if (!renderer) mermaidRenderer.load(content).catch(() => {}); // the code stays
  }, [content, renderer]);
  const drawn = useMemo((): Drawn | null => {
    try {
      return renderer?.(content, idPrefix) ?? null;
    } catch {
      return null; // not a diagram anyone can draw: the code stays
    }
  }, [content, idPrefix, renderer]);
  return drawn ? <Diagram drawn={drawn} onSource={onSource} /> : <>{code}</>;
}

function Diagram({ drawn, onSource }: { drawn: Drawn; onSource: () => void }): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null);
  const [large, setLarge] = useState<{ src: string; background: string } | null>(null);
  useLayoutEffect(() => {
    const svg = ref.current?.querySelector?.('svg');
    if (!svg || !mermaidSvgHasAuthoredLabelColors(drawn.svg)) return;
    readableMermaidLabels(svg);
    // Again when the theme changes; only diagrams with label colours of their own watch it.
    const themeChange = new MutationObserver(() => readableMermaidLabels(svg));
    themeChange.observe(document.documentElement, { attributes: true, attributeFilter: ['data-constellation-theme', 'data-constellation-mode'] });
    return () => themeChange.disconnect();
  }, [drawn]);
  return (
    <>
      <button ref={ref} type="button" className="fm-md-image fm-mermaid fm-shown" aria-label="View image: Image"
        style={{ '--diagram-width': `${drawn.width}px`, '--diagram-shape': drawn.width / drawn.height } as CSSProperties}
        dangerouslySetInnerHTML={{ __html: drawn.svg }}
        onClick={() => {
          const svg = ref.current?.querySelector('svg');
          if (!svg) return;
          const picture = standaloneMermaidSvg(svg);
          setLarge({ src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(picture.svg)}`, background: picture.background });
        }} />
      <PanZoomImageDialog open={large !== null} onOpenChange={() => setLarge(null)} src={large?.src} size={drawn}
        background={large?.background} title="Image" showTitle toolbarActions={
          <button type="button" className="fm-pz-tool" aria-label="Source" title="Source" onClick={onSource}><Code /></button>
        } />
    </>
  );
}
