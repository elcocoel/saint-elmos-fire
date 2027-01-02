// fire host file (the Fire coordinator's call): "Pair a phone", one row in the rail's Appearance menu, and
// its one window on the shared overlay (the notices standard: one head with the faint line and the ×, the shared
// dismiss, micro copy only). The press is the consent: the engine's phone door goes on then, not before
// (engine/fire_engine/phone_door.py, POST /api/phone/pair), and off when this window closes with no phone paired. With a
// phone paired it stays on, and the row says so. The window shows the pairing QR (a fresh single-use ticket before
// the last one runs out or once a phone has used it), one line, and the paired phones, each with Remove.
// A door whose engine has no phone door (another app's, an engine with FIRE_PHONE=0) answers 404: no row.
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DeviceMobile } from '@phosphor-icons/react';
import { watchView } from '@elmo/ui/view-changes';
import { useDismiss } from '@elmo/ui/dismiss';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import './phone-pair.css';

/** build: the app's build as its web view last said it ("early": before it said, build 5 or earlier; null: not seen yet).
 *  connected: Fire is open on it and reaches this machine now. */
type Device = { id: string; name: string; paired_at?: number | null; build?: string | null; connected?: boolean };
const buildLabel = (build?: string | null) => build === 'early' ? 'Build 5 or earlier' : build ? `Build ${build}` : '';
export type PhoneState = { available: boolean; on: boolean; devices: Device[]; showMobileButton?: boolean; relay?: boolean;
  error?: { code: string; text: string } | null };
type Ticket = { svg: string; expires_at: number };

const RENEW_BEFORE_S = 30;
const PHONE_CHANGED = 'fire:phone-changed';

async function call<T>(method: 'GET' | 'POST', path: string, body: object = {}): Promise<T | null> {
  try {
    const response = await fetch(path, { method, cache: 'no-store',
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(body) : undefined });
    if (response.status === 404 && path === '/api/phone') return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

const phoneReaders = new Set<(state: PhoneState | null) => void>();
let phoneFeed: ReturnType<typeof watchView<PhoneState | null>> | undefined;
let phoneState: PhoneState | null = null;

const readPhoneState = () => { void phoneFeed?.refresh(); };

/** The engine's phone door, one snapshot shared by the rail, Settings and the pairing window, read again when the
 *  engine says it changed (pairing, removal, on and off); null while unknown or when this engine has none. */
export function usePhoneState(): [PhoneState | null, () => void] {
  const [state, setState] = useState(phoneState);
  useEffect(() => {
    phoneReaders.add(setState);
    setState(phoneState);
    if (!phoneFeed) {
      phoneFeed = watchView('phone', () => call<PhoneState>('GET', '/api/phone'), (next) => {
        phoneState = next?.available ? next : null;
        for (const reader of phoneReaders) reader(phoneState);
      });
      window.addEventListener(PHONE_CHANGED, readPhoneState);
    }
    return () => {
      phoneReaders.delete(setState);
      if (!phoneReaders.size) {
        phoneFeed?.stop();
        phoneFeed = undefined;
        phoneState = null;
        window.removeEventListener(PHONE_CHANGED, readPhoneState);
      }
    };
  }, []);
  return [state, readPhoneState];
}

function onWords(state: PhoneState): string | null {
  const n = state.devices.length;
  if (!state.on || n === 0) return null;
  return n === 1 ? 'On · 1 phone' : `On · ${n} phones`;
}

/** The Appearance menu's row. */
export function PhonePairRow({ onOpen }: { onOpen: () => void }) {
  const [state] = usePhoneState();
  if (!state) return null;
  const words = onWords(state);
  return (
    <>
      <div className="fm-menu-head">Phone</div>
      <button type="button" role="menuitem" className="fm-menu-item fm-phone-row" data-phone-trigger=""
        data-surface-human-only="" onClick={onOpen}>
        <span>Pair a phone</span>
        {words ? <span className="fm-phone-row-state">{words}</span> : null}
      </button>
    </>
  );
}

/** The rail entry only reads availability until the user opens the pairing window. */
export function PhonePairRailButton({ onOpen, open }: { onOpen: () => void; open: boolean }) {
  const [state] = usePhoneState();
  if (!state || state.showMobileButton === false) return null;
  const words = onWords(state);
  return (
    <button type="button" className="fm-icon" aria-label="Pair a phone"
      title={words ? `Pair a phone · ${words}` : 'Pair a phone'}
      aria-haspopup="dialog" aria-expanded={open} data-phone-trigger="" data-surface-human-only="" onClick={onOpen}>
      <DeviceMobile aria-hidden="true" focusable="false" />
    </button>
  );
}

/** Takes a paired device off this machine's list. */
export function useRemovePhone(onChange?: (next: Device[]) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove(device: Device) {
    setBusy(true);
    setError('');
    try {
      const result = await call<{ ok: boolean; devices: Device[] }>(
        'POST', `/api/phone/devices/${encodeURIComponent(device.id)}/revoke`);
      if (!result?.ok) { setError('Not removed'); return; }
      onChange?.(result.devices);
      window.dispatchEvent(new Event(PHONE_CHANGED));
    } finally { setBusy(false); }
  }
  return { remove, busy, error };
}
/** Beside a paired device's name: that it is on, while it is connected, and which build of the app it runs. */
export const phoneOnline = (device: Device) => [device.connected && 'On', buildLabel(device.build)].filter(Boolean).join(' · ');

export function PhoneDeviceRows({ devices, onChange }: { devices: Device[]; onChange?: (next: Device[]) => void }) {
  const { remove, busy, error } = useRemovePhone(onChange);
  return <>
    {error && <p role="alert">{error}</p>}
    <div className="fm-phone-devices" aria-label="Paired devices">
      {devices.map(device => <div key={device.id} className="fm-phone-device">
        <DeviceMobile aria-hidden="true" />
        <span className="fm-phone-device-name">{device.name}</span>
        <span className="fm-phone-device-state">{phoneOnline(device)}</span>
        <button type="button" className="fm-overlay-control" data-surface-human-only=""
          disabled={busy} onClick={() => void remove(device)}>Remove</button>
      </div>)}
    </div>
  </>;
}

/** The pairing window's line. Without a relay on this computer (the engine's `relay`), a paired phone reaches it
 *  only on this Wi-Fi, and the line says so. */
export function pairingLine(relay: boolean): string {
  return `${relay ? 'Fire Relay' : 'Works only on this Wi-Fi'} · scan with Fire on the phone`;
}

/** The code on screen: the press is the consent, so the door goes on and a ticket comes back; a fresh one before this one
 *  runs out, and at once when a phone has paired, as a code is good for one phone. */
export function usePairingCode(state: PhoneState | null) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [relay, setRelay] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [used, setUsed] = useState(0);
  const known = useRef<Set<string> | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pair = async () => {
      const answer = await call<Ticket & PhoneState & { ok: boolean; text?: string }>('POST', '/api/phone/pair');
      if (stopped) return;
      if (answer?.ok) {
        setTicket({ svg: answer.svg, expires_at: answer.expires_at });
        setDevices(answer.devices);
        setRelay(answer.relay === true);
        setError(null);
        timer = setTimeout(pair, Math.max(5, answer.expires_at - Date.now() / 1000 - RENEW_BEFORE_S) * 1000);
      } else {
        setError(answer?.text ?? 'Pairing didn’t open');
      }
    };
    void pair();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [used]);

  // A phone that pairs shows up here at once: the engine says the door changed, and the shared snapshot is read again.
  useEffect(() => {
    if (!state) return;
    setDevices(state.devices);
    const ids = state.devices.map((device) => `${device.id} ${device.paired_at ?? ''}`);
    if (known.current && ids.some((id) => !known.current!.has(id))) setUsed((count) => count + 1);
    known.current = new Set(ids);
  }, [state]);
  return { ticket, devices, setDevices, relay, error };
}

/** The pairing window: the QR, one line, the paired phones. Closing it turns the door off unless a phone is paired, or was
 *  removed and hasn't heard it yet. */
export function PhonePairWindow({ onClose }: { onClose: () => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const [state] = usePhoneState();
  const { ticket, devices, setDevices, relay, error } = usePairingCode(state);
  const close = useCallback(() => {
    void call('POST', '/api/phone/close').then(() => window.dispatchEvent(new Event(PHONE_CHANGED)));
    onClose();
  }, [onClose]);
  useDismiss(true, close, [frame]);

  return createPortal(
    <div className="fm-backdrop fm-phone-layer" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
      <div ref={frame} className="fm-window fm-phone-window" role="dialog" aria-modal="true"
        aria-labelledby="fm-phone-title" data-surface-human-only="" tabIndex={-1}>
        <SurfaceHead id="fm-phone-title" icon={<DeviceMobile aria-hidden="true" />} title="Pair a phone" onClose={close} />
        <div className="fm-window-body fm-phone-body">
          <div className="fm-phone-qr" role="img" aria-label="Pairing code"
            data-ready={ticket && !error ? 'true' : 'false'}
            // The engine's own SVG (fire_engine/qr.py): one path in currentColor, nothing else.
            dangerouslySetInnerHTML={ticket && !error ? { __html: ticket.svg } : undefined} />
          {error ? <p className="fm-phone-line" role="alert" data-tone="error">{error}</p>
            : <p className="fm-phone-line" data-relay={relay ? 'true' : 'false'}>{pairingLine(relay)}</p>}
          {devices.length > 0 && <PhoneDeviceRows devices={devices} onChange={setDevices} />}
        </div>
      </div>
    </div>,
    document.body,
  );
}
