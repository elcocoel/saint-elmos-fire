// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Drop the Supabase service mark (nothing in Fire names it).
'use client';

/**
 * SF Symbol → inline SVG. The manifest declares icons by their Swift SF Symbol
 * name (the same string the native render uses), bound by the drift check. This
 * maps the common ones to simple stroke glyphs (currentColor, on-brand, no
 * emoji); unknown names fall back to a neutral ring. The CONTRACT is the name —
 * a fallback glyph never desyncs the manifest from Swift.
 */
import type { ReactElement } from 'react';

const P = (d: string) => <path d={d} />;
const DEFAULT_ICON_SIZE = 'size-[var(--s4)]';

const SERVICE_MARKS: Record<string, { asset: string; preserveColor?: boolean }> = {
  openai: { asset: '/service-marks/openai.svg' },
  anthropic: { asset: '/service-marks/anthropic.svg' },
  github: { asset: '/service-marks/github.svg' },
  figma: { asset: '/service-marks/figma.svg', preserveColor: true },
  gemini: { asset: '/service-marks/gemini.svg', preserveColor: true },
};

const GLYPHS: Record<string, ReactElement> = {
  desktopcomputer: <><rect x="2" y="3" width="12" height="8" rx="1" /><path d="M8 11v3M5 14h6" /></>,
  checklist: <>{P('M2.5 4.5h6M2.5 8h6M2.5 11.5h4')}<path d="M10.5 4.2l1.2 1.2 2-2.2" /><path d="M10.5 10.7l1.2 1.2 2-2.2" /></>,
  'person.badge.key': <><circle cx="6.5" cy="5" r="2.3" /><path d="M2.7 13c.4-2.2 2-3.4 3.8-3.4 1 0 1.9.4 2.6 1" /><circle cx="11.5" cy="11.5" r="1.4" /><path d="M12.8 11.5h1.4" /></>,
  'person.crop.circle': <><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="6.6" r="1.9" /><path d="M4.4 12.4c.6-1.9 2-2.6 3.6-2.6s3 .7 3.6 2.6" /></>,
  'person.crop.circle.badge.exclamationmark': <><circle cx="7" cy="8" r="5" /><circle cx="7" cy="6.7" r="1.7" /><path d="M3.8 12c.6-1.7 1.8-2.4 3.2-2.4 1 0 1.9.3 2.5 1" /><path d="M12.6 6v2.4M12.6 10.4v.2" /></>,
  'building.2': <>{P('M3 13.5V4.5l4-1.5v10.5')}<path d="M7 6.5l5 1.5v5.5H3" /><path d="M9 9.5h1.2M9 11.3h1.2M4.6 6.4v.2M4.6 8.4v.2M4.6 10.4v.2" /></>,
  sparkles: <><path d="M8 2.5l1.1 3.1 3.1 1.1-3.1 1.1L8 11l-1.1-3.1L3.8 6.8l3.1-1.1z" /><path d="M12 10.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z" /></>,
  cpu: <><rect x="4.5" y="4.5" width="7" height="7" rx="1" /><rect x="6.6" y="6.6" width="2.8" height="2.8" rx=".4" />{P('M6.3 4.5V2.8M9.7 4.5V2.8M6.3 13.2v-1.7M9.7 13.2v-1.7M4.5 6.3H2.8M4.5 9.7H2.8M13.2 6.3h-1.7M13.2 9.7h-1.7')}</>,
  'waveform.path.ecg': P('M1.5 8h2.2l1.3-3.5L7.4 12l1.6-5 1.2 2.2h4.3'),
  terminal: <><rect x="2.5" y="3.5" width="11" height="9" rx="1.2" />{P('M5 6.6l2 1.6-2 1.6M8.4 10.2h3')}</>,
  paintbrush: <><path d="M11 2.6c1 .9 1.4 2.2.4 3.6L8.2 9.7 6.4 7.9 9.7 4.3c1.2-1.2 0 0 1.3-1.7z" /><path d="M6.4 7.9l-2.2 2.2c-.9.9-1 2.4-1.8 2.9 1.2.3 2.7-.1 3.6-1l2.2-2.3z" /></>,
  'slider.horizontal.3': <>{P('M2.5 4.5h11M2.5 8h11M2.5 11.5h11')}<circle cx="10" cy="4.5" r="1.3" fill="currentColor" stroke="none" /><circle cx="5.5" cy="8" r="1.3" fill="currentColor" stroke="none" /><circle cx="11" cy="11.5" r="1.3" fill="currentColor" stroke="none" /></>,
  'doc.text.magnifyingglass': <><path d="M4 2.5h4.5L11 5v4.2" /><path d="M4 2.5v8.5" /><path d="M5.7 5.5h2.2M5.7 7.3h3" /><circle cx="9.6" cy="11" r="2" /><path d="M11.1 12.5l1.6 1.6" /></>,
  'info.circle': <><circle cx="8" cy="8" r="5.5" /><path d="M8 7.3v3.2M8 5.2v.2" /></>,
  'checkmark.seal': <><path d="M8 2.2l1.5 1.1 1.8-.2.6 1.7 1.5 1-.6 1.8.6 1.8-1.5 1-.6 1.7-1.8-.2L8 13.8l-1.5-1.1-1.8.2-.6-1.7-1.5-1 .6-1.8L2.1 6l1.5-1 .6-1.7 1.8.2z" /><path d="M6 8l1.5 1.5L10.2 6.5" /></>,
  key: <><circle cx="5.5" cy="8" r="2.6" />{P('M7.9 7.2h5.6M11.7 7.2v1.8M13.5 7.2v2.2')}</>,
  'key.radiowaves.forward': <><circle cx="5" cy="9" r="2.3" />{P('M7.2 8.3h3.6M9.6 8.3v1.6')}<path d="M12 5.4a3.2 3.2 0 010 5M13.4 4a5 5 0 010 7.8" /></>,
  network: <><circle cx="8" cy="8" r="5.5" />{P('M2.5 8h11M8 2.5v11')}<path d="M8 2.5c2 1.6 2 9.4 0 11M8 2.5c-2 1.6-2 9.4 0 11" /></>,
  'point.3.connected.trianglepath.dotted': <><circle cx="8" cy="3.5" r="1.4" /><circle cx="3.5" cy="12" r="1.4" /><circle cx="12.5" cy="12" r="1.4" />{P('M8 5v.2M6.4 9.4l-.1.2M9.6 9.4l.1.2M5.5 12h5')}</>,
  link: <><path d="M6.5 9.5l3-3" /><path d="M7.3 4.8l1-1a2.4 2.4 0 013.4 3.4l-1.4 1.4" /><path d="M8.7 11.2l-1 1a2.4 2.4 0 01-3.4-3.4l1.4-1.4" /></>,
  creditcard: <><rect x="2.3" y="4" width="11.4" height="8" rx="1.3" />{P('M2.3 6.6h11.4M4.5 9.6h2.5')}</>,
  'rectangle.portrait.and.arrow.right': <><path d="M8.5 3.5H4.2v9h4.3" />{P('M7.5 8h6M11.3 5.8L13.7 8l-2.4 2.2')}</>,
  // The browser-style refresh, for reauthorizing an authorization in place
  // (ADR-0142). A near-closed ring with one arrowhead: something is being
  // renewed, not reversed.
  'arrow.clockwise': <><path d="M13 8a5 5 0 11-1.6-3.7" />{P('M13.4 2.5v2.9h-2.9')}</>,
  'sun.max': <><circle cx="8" cy="8" r="2.6" />{P('M8 2v1.4M8 12.6V14M2 8h1.4M12.6 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1')}</>,
  textformat: P('M3 12l2.6-7 2.6 7M3.9 9.8h3.4M9.4 12V6.5M9.4 6.5h2.2a1.7 1.7 0 010 3.4H9.4'),
  'circle.hexagongrid': <><circle cx="8" cy="4" r="1.7" /><circle cx="4.3" cy="10" r="1.7" /><circle cx="11.7" cy="10" r="1.7" /></>,
  lock: <><rect x="3.5" y="7" width="9" height="6" rx="1.2" /><path d="M5.4 7V5.4a2.6 2.6 0 015.2 0V7" /></>,
  'cable.connector': <><path d="M5.2 2.8v3M10.8 2.8v3M4.4 5.8h7.2v2.1a3.6 3.6 0 01-7.2 0z" /><path d="M8 11.5v1.8" /></>,
  shield: <><path d="M8 2.5l5 1.8v3.5c0 3-2 5-5 6-3-1-5-3-5-6V4.3z" /><path d="M5.8 8l1.4 1.4 3-3" /></>,
  'wrench.and.screwdriver': <><path d="M10.8 2.7l2.5 2.5-6.9 6.9-2.1.6.6-2.1z" /><path d="M3.5 3.7l2.2 2.2M4.6 2.6L2.4 4.8l2.2 2.2" /></>,
  'brain.head.profile': <><path d="M11.5 13v-2.2c1.2-.5 2-1.8 2-3.2 0-2.2-1.9-4-4.3-4-2 0-3.7 1.2-4.2 2.9-1 .3-1.7 1.2-1.7 2.2 0 .7.3 1.3.8 1.7L4 13" /><path d="M9 5.5c-.7.4-.7 1.6 0 2-.7.4-.7 1.6 0 2" /></>,
  'minus.circle': <><circle cx="8" cy="8" r="5.5" />{P('M5.5 8h5')}</>,
  'exclamationmark.triangle': <><path d="M8 2.4l6 10.5H2z" /><path d="M8 6.1v3.1M8 11.2v.2" /></>,
  signature: P('M2.5 11c2-.5 3-4 4-4s.5 3 1.5 3 1.5-2 2.5-2 1 1.4 2.5 1.4'),
  'sidebar.leading': <><rect x="2.5" y="3.5" width="11" height="9" rx="1.2" />{P('M6 3.5v9')}</>,
  bolt: P('M8.5 2.5L4 8.8h3l-.5 4.7L11 7.2H8z'),
  dollarsign: <><path d="M8 2.5v11" /><path d="M10.8 4.5H7.1a1.9 1.9 0 000 3.8h1.8a1.9 1.9 0 010 3.8H5.1" /></>,
  wand: <><path d="M8 2.5l.8 2 .8-2M3 13l7-7M11.5 5.5l1.5-1.5" /></>,
  'circle.lefthalf.filled': <><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5a5.5 5.5 0 010 11z" fill="currentColor" stroke="none" /></>,
  'folder.badge.gearshape': <><path d="M2.5 11.8V5a.9.9 0 01.9-.9h2.4l1.1 1.3h5.7a.9.9 0 01.9.9v1.3" /><path d="M2.5 11.8a.9.9 0 00.9.9h3.7" /><circle cx="11.3" cy="11.4" r="1.7" /><path d="M11.3 9.3v-.6M11.3 14.1v-.6M13.5 11.4h.6M8.5 11.4h.6" /></>,
};

const ALIASES: Record<string, string> = {
  'wand.and.stars': 'sparkles',
  'mark.github': 'terminal',
  'doc.text': 'doc.text.magnifyingglass',
  paintpalette: 'paintbrush',
  'cylinder.split.1x2': 'network',
};

export function SettingsIcon({ name, className }: { name: string; className?: string }): ReactElement {
  if (name.startsWith('service:')) {
    const service = name.slice('service:'.length);
    const mark = SERVICE_MARKS[service];
    if (mark?.preserveColor) {
      return <img src={mark.asset} alt="" className={className ?? DEFAULT_ICON_SIZE} aria-hidden="true" />;
    }
    if (mark) {
      return (
        <span
          className={className ?? DEFAULT_ICON_SIZE}
          aria-hidden="true"
          style={{
            display: 'inline-block',
            backgroundColor: 'currentColor',
            maskImage: `url(${mark.asset})`,
            maskPosition: 'center',
            maskRepeat: 'no-repeat',
            maskSize: 'contain',
          }}
        />
      );
    }
  }

  const key = ALIASES[name] ?? name;
  const glyph = GLYPHS[key];
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? DEFAULT_ICON_SIZE}
      aria-hidden="true"
    >
      {glyph ?? <circle cx="8" cy="8" r="3.2" />}
    </svg>
  );
}
