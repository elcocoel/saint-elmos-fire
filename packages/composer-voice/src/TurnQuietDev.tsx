// fire host file, dev only (`?dev=quiet` on a dev server; never in a release build): the
// quiet-moment countdown's tuning (turn-quiet.ts) and a player for its three endings without a microphone.
'use client';

import { useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import {
  TURN_QUIET_DEFAULTS,
  turnQuietSettings,
  useTurnQuietSettings,
  type TurnQuietEasing,
  type TurnQuietSettings,
} from './turn-quiet';
import { turnQuietPlayer } from './turn-quiet-player';

const STORE = 'fm:turnQuiet:dev:v1';
const EASINGS: readonly TurnQuietEasing[] = ['linear', 'ease-in', 'ease-out', 'ease-in-out'];
type Timing = { speakS: number; sentAtS: number; resumeAtS: number; gateS: number };
const TIMING_DEFAULTS: Timing = { speakS: 1.5, sentAtS: 1.2, resumeAtS: 2.5, gateS: 0.2 };

function load<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? { ...fallback, ...JSON.parse(raw) } : fallback; } catch { return fallback; }
}
function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* a private window: the values last this page only */ }
}

const panel: CSSProperties = {
  position: 'fixed', top: 'var(--s3)', right: 'var(--s3)', zIndex: 2147483000, width: 'calc(var(--s12) * 6.5)',
  maxHeight: 'calc(100vh - var(--s6))', overflow: 'auto', padding: 'var(--s3)', borderRadius: 'var(--radius-md)',
  background: 'var(--surface-card)', color: 'var(--text-primary)',
  border: '1px solid var(--border-subtle)', boxShadow: '0 8px 24px rgb(0 0 0 / 0.25)', fontSize: 12, lineHeight: 1.3,
  display: 'grid', gap: 'var(--s3)',
};
const group: CSSProperties = { display: 'grid', gap: 'var(--s1)', paddingTop: 'var(--s2)', borderTop: '1px solid var(--border-subtle)' };
const row: CSSProperties = { display: 'grid', gridTemplateColumns: '5.5em 1fr 4.5em', alignItems: 'center', gap: 'var(--s2)' };
const value: CSSProperties = { textAlign: 'right', color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' };
const buttons: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 'var(--s1)' };
const button = (on = false): CSSProperties => ({
  padding: '3px 8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)', cursor: 'pointer',
  background: on ? 'var(--accent)' : 'var(--surface-muted)', color: on ? 'var(--surface-card)' : 'var(--text-primary)', font: 'inherit',
});

function Slider({ name, v, min, max, step, unit, onChange }: {
  name: string; v: number; min: number; max: number; step: number; unit: string; onChange: (v: number) => void;
}) {
  return (
    <label style={row}>
      <span>{name}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => onChange(Number(e.target.value))} />
      <span style={value}>{v}{unit}</span>
    </label>
  );
}
function Choice<T extends string>({ name, v, options, onChange }: { name: string; v: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <div style={row}>
      <span>{name}</span>
      <div style={{ ...buttons, gridColumn: '2 / 4' }}>
        {options.map((o) => <button key={o} type="button" style={button(o === v)} onClick={() => onChange(o)}>{o}</button>)}
      </div>
    </div>
  );
}
const Group = ({ children }: { children: ReactNode }) => <div style={group}>{children}</div>;

export default function TurnQuietDev() {
  const s = useTurnQuietSettings();
  const player = useSyncExternalStore(turnQuietPlayer.subscribe, turnQuietPlayer.get, turnQuietPlayer.get);
  const [timing, setTiming] = useState<Timing>(() => load(`${STORE}:timing`, TIMING_DEFAULTS));
  const [copied, setCopied] = useState(false);
  useEffect(() => { turnQuietSettings.set(load(STORE, TURN_QUIET_DEFAULTS)); }, []);
  useEffect(() => () => turnQuietPlayer.stop(), []);

  const set = (patch: Partial<TurnQuietSettings>) => { const next = { ...s, ...patch }; turnQuietSettings.set(next); save(STORE, next); };
  const time = (patch: Partial<Timing>) => { const next = { ...timing, ...patch }; setTiming(next); save(`${STORE}:timing`, next); };
  const fallbackAt = s.delay + (s.source === 'fallback' ? s.duration : 6) + timing.gateS;

  const scenarios: Record<string, () => void> = {
    'Sent early': () => turnQuietPlayer.play('Sent early', [
      { state: 'quiet', seconds: 0.4 }, { state: 'speaking', seconds: timing.speakS },
      { state: 'stopping', seconds: timing.sentAtS }, { state: 'quiet', seconds: 0 },
    ]),
    Fallback: () => turnQuietPlayer.play('Fallback', [
      { state: 'quiet', seconds: 0.4 }, { state: 'speaking', seconds: timing.speakS },
      { state: 'stopping', seconds: fallbackAt }, { state: 'quiet', seconds: 0 },
    ]),
    'Speaks again': () => turnQuietPlayer.play('Speaks again', [
      { state: 'quiet', seconds: 0.4 }, { state: 'speaking', seconds: timing.speakS },
      { state: 'stopping', seconds: timing.resumeAtS }, { state: 'speaking', seconds: timing.speakS },
      { state: 'stopping', seconds: timing.sentAtS }, { state: 'quiet', seconds: 0 },
    ]),
  };

  return (
    <aside style={panel} aria-label="Quiet countdown (dev)" data-turn-quiet-dev="">
      <div style={buttons}>
        {Object.entries(scenarios).map(([name, run]) => (
          <button key={name} type="button" style={button(player?.scenario === name)} onClick={run}>{name}</button>
        ))}
        <button type="button" style={button()} onClick={() => turnQuietPlayer.stop()}>Off</button>
      </div>
      <div style={{ ...value, textAlign: 'left' }} data-turn-quiet-dev-state="">{player ? `${player.scenario} · ${player.state}` : 'Mic'}</div>
      <Group>
        <Slider name="Speech" v={timing.speakS} min={0.5} max={4} step={0.1} unit=" s" onChange={(v) => time({ speakS: v })} />
        <Slider name="Sent at" v={timing.sentAtS} min={0.2} max={6} step={0.1} unit=" s" onChange={(v) => time({ sentAtS: v })} />
        <Slider name="Speaks at" v={timing.resumeAtS} min={0.2} max={6} step={0.1} unit=" s" onChange={(v) => time({ resumeAtS: v })} />
        <Slider name="Gate" v={timing.gateS} min={0} max={0.5} step={0.02} unit=" s" onChange={(v) => time({ gateS: v })} />
      </Group>
      <Group>
        <Choice name="Source" v={s.source} options={['fallback', 'open'] as const} onChange={(v) => set({ source: v })} />
        <Slider name="Delay" v={s.delay} min={0} max={2} step={0.05} unit=" s" onChange={(v) => set({ delay: v })} />
        {s.source === 'fallback'
          ? <Slider name="Duration" v={s.duration} min={1} max={10} step={0.1} unit=" s" onChange={(v) => set({ duration: v })} />
          : <Slider name="Tau" v={s.openTau} min={0.5} max={10} step={0.1} unit=" s" onChange={(v) => set({ openTau: v })} />}
        <Choice name="Easing" v={s.easing} options={EASINGS} onChange={(v) => set({ easing: v })} />
      </Group>
      <Group>
        <Slider name="Early" v={s.earlyMs} min={0} max={800} step={10} unit=" ms" onChange={(v) => set({ earlyMs: v })} />
        <Choice name="Early easing" v={s.earlyEasing} options={EASINGS} onChange={(v) => set({ earlyEasing: v })} />
        <Slider name="Hold" v={s.holdMs} min={0} max={800} step={10} unit=" ms" onChange={(v) => set({ holdMs: v })} />
        <Slider name="Return" v={s.returnMs} min={0} max={1000} step={10} unit=" ms" onChange={(v) => set({ returnMs: v })} />
      </Group>
      <Group>
        <Slider name="Spring" v={s.springMs} min={0} max={1200} step={10} unit=" ms" onChange={(v) => set({ springMs: v })} />
        <Slider name="Overshoot" v={s.springOvershoot} min={0} max={0.3} step={0.01} unit="" onChange={(v) => set({ springOvershoot: v })} />
      </Group>
      <Group>
        <Slider name="End" v={s.endPx} min={0} max={12} step={1} unit=" px" onChange={(v) => set({ endPx: v })} />
        <Slider name="Fade" v={s.fade} min={0} max={1} step={0.05} unit="" onChange={(v) => set({ fade: v })} />
      </Group>
      <div style={buttons}>
        <button type="button" style={button()} onClick={() => { set(TURN_QUIET_DEFAULTS); time(TIMING_DEFAULTS); }}>Reset</button>
        <button
          type="button"
          style={button(copied)}
          onClick={() => {
            void navigator.clipboard?.writeText(JSON.stringify(s, null, 2)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
          }}
        >Copy</button>
      </div>
    </aside>
  );
}
