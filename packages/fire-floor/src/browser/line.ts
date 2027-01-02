// The pane's line to its chat's page in the engine (fire_engine/browser/routes.py, `/api/browser/pane`): the page's film comes in
// (film.ts), the person's hands go out. Places are parts of the picture, 0 to 1: the page's own size is the engine's to know.
import type { Acts } from './agent-at-work';
import type { Pointed } from './pointed';

export type Box = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number; dots: number; zoom: number };
export type Row = { label: string; off: boolean };
/** The package that has what this one lacks. */
export type Instead = { name: string; url: string };
export type Heard =
  | { t: 'page'; url: string; title: string; back: boolean; forward: boolean; loading: boolean }
  | { t: 'at'; n: number; box: Box | null }
  | ({ t: 'picked'; n: number } & (Omit<Pointed, 'more'> | { file: null; name?: undefined }))
  | { t: 'caret'; box: Omit<Box, 'w'> | null }
  | { t: 'copied'; n: number; text?: string; html?: string }
  | ({ t: 'list'; now: number; rows: Row[] } & Box)
  | { t: 'clip'; text: string; html: string }
  | { t: 'found'; n: number; now: number; total: number }
  | ({ t: 'day'; kind: string; now: string; least: string; most: string; step: string } & Box)
  | { t: 'cursor'; shape: string }
  | { t: 'menu'; typing: boolean; chosen: string; link: string; image: string }
  | ({ t: 'agent' } & Acts)
  | { t: 'files'; id: string; many: boolean }
  | { t: 'asks'; id: string; kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; text: string; said: string; from: string }
  | { t: 'asks'; id: string; kind: 'auth'; from: string; again: boolean }
  | { t: 'asks'; id: string; kind: 'use'; from: string; wants: ('camera' | 'microphone' | 'geolocation' | 'notifications')[] }
  | { t: 'asks'; id: string; kind: 'passkey'; from: string }
  | { t: 'answered' } | { t: 'fetching'; percent: number; url: string } | { t: 'failed'; instead?: Instead } | { t: 'closed' }
  | { t: 'download'; id: string; name: string };

export type Line = { say: (what: Record<string, unknown>) => void; close: () => void };

const AGAIN_MS = 800;

/** Opens the line and keeps it open until `close`. `can`: the kinds of video this window shows. */
export function openLine(chat: string, size: Size, can: string[], on: {
  heard: (what: Heard) => void; film: (piece: ArrayBuffer) => void; open: () => void;
}): Line {
  let socket: WebSocket | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const connect = () => {
    const url = new URL('/api/browser/pane', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = new URLSearchParams({ chat, can: can.join(' '), ...Object.fromEntries(Object.entries(size).map(([key, value]) => [key, String(value)])) }).toString();
    const current = new WebSocket(url);
    let failed = false;
    socket = current;
    current.binaryType = 'arraybuffer';
    current.onopen = () => on.open();
    current.onmessage = ({ data }) => {
      if (over) return;
      if (typeof data === 'string') {
        const what = JSON.parse(data) as Heard;
        failed ||= what.t === 'failed';
        on.heard(what);
        return;
      }
      on.film(data as ArrayBuffer);
    };
    current.onclose = () => { if (!over && !failed) again = setTimeout(connect, AGAIN_MS); };
  };
  connect();
  return {
    say: (what) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(what)); },
    close: () => { over = true; clearTimeout(again); socket?.close(); },
  };
}
