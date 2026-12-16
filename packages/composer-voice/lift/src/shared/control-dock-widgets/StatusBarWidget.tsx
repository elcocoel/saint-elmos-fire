"use client";

import type { ReactNode } from "react";
import { ListeningVoicePresence } from "./ListeningVoicePresence";
import type {
  ListeningPresenceForm,
  VoiceIdGatePort,
  VoiceSignalPort,
} from "./voice-signal-ports";

/**
 * THE status bar. Same history as its neighbour: born with a body on
 * 2026-07-18, given a `content` slot the same evening so the door's incumbent
 * markup could be moved inside it, and the body deleted three weeks later as
 * the dead code it had become. This is the body Fire has been proving in
 * production, hoisted rather than reconstructed.
 *
 * Every string here arrives resolved. The status bar states what is true; it
 * does not decide what is true, and it never composes copy — that is the door's
 * module rail, which knows the vocabulary and the surface.
 */

/** One primary action offered inline in the bar, or none. */
export interface StatusBarAction {
  label: string;
  onPress?: () => void;
}

/** The live-microphone meter, when this surface shows one. */
export interface StatusBarListeningPresence {
  form: ListeningPresenceForm;
  port: VoiceSignalPort;
  voiceIdGate: VoiceIdGatePort;
  regionLabel: string;
  meterLabel: string;
}

/**
 * The single-line operating strip: one permission zone, one announcement zone
 * (which also carries the meter and the primary action), one instruction zone.
 */
export interface StatusBarOperatingStrip {
  typography?: string;
  instructionAlignment?: string;
  announcementAlignment?: string;
  announcement?: string | null;
  instruction?: ReactNode;
  action?: StatusBarAction | null;
  listeningPresence?: StatusBarListeningPresence | null;
}

/**
 * The stacked-row layout: a listening row OR an idle row, then an alert row
 * when something is holding the floor.
 */
export interface StatusBarRows {
  listening: boolean;
  label?: string | null;
  /** `danger` while an agent is speaking over you; `active` otherwise. */
  labelTone?: "active" | "danger";
  detail?: string | null;
  idleLabel?: string | null;
  alertMessage?: string | null;
  alertAction?: StatusBarAction | null;
}

export interface StatusBarWidgetProps {
  /** What a screen reader calls this region. App-owned. */
  regionLabel: string;
  /** Present only when the door's module places permission in the status bar. */
  permissionControl?: ReactNode;
  /** Exactly one layout is supplied; supplying the strip selects it. */
  operatingStrip?: StatusBarOperatingStrip | null;
  rows?: StatusBarRows | null;
}

export function StatusBarWidget({
  regionLabel,
  permissionControl,
  operatingStrip = null,
  rows = null,
}: StatusBarWidgetProps) {
  return (
    <section
      className="se-status-bar-widget"
      data-widget-body="status-bar"
      aria-label={regionLabel}
    >
      {operatingStrip ? (
        <div
          className="se-status-bar-operating"
          data-status-layout="operating-strip"
          data-status-typography={operatingStrip.typography}
          data-instruction-alignment={operatingStrip.instructionAlignment}
          data-announcement-alignment={operatingStrip.announcementAlignment}
        >
          <div className="se-status-bar-zone se-status-bar-zone--permission">
            {permissionControl ? (
              <div className="se-status-bar-permission">{permissionControl}</div>
            ) : null}
          </div>
          <div
            className="se-status-bar-zone se-status-bar-zone--announcement"
            aria-live="polite"
          >
            {operatingStrip.announcement ? <span>{operatingStrip.announcement}</span> : null}
            {operatingStrip.listeningPresence ? (
              <ListeningVoicePresence
                port={operatingStrip.listeningPresence.port}
                voiceIdGate={operatingStrip.listeningPresence.voiceIdGate}
                form={operatingStrip.listeningPresence.form}
                regionLabel={operatingStrip.listeningPresence.regionLabel}
                meterLabel={operatingStrip.listeningPresence.meterLabel}
              />
            ) : null}
            {operatingStrip.action ? (
              <button
                type="button"
                className="se-status-bar-primary-action"
                onClick={operatingStrip.action.onPress}
              >
                {operatingStrip.action.label}
              </button>
            ) : null}
          </div>
          <div className="se-status-bar-zone se-status-bar-zone--instruction">
            {operatingStrip.instruction}
          </div>
        </div>
      ) : rows ? (
        <>
          {rows.listening ? (
            <div className="se-status-bar-row">
              <div className="se-status-bar-copy">
                <span className="se-status-bar-label" data-tone={rows.labelTone}>
                  {rows.label}
                </span>
                <span className="se-status-bar-detail">{rows.detail}</span>
              </div>
              {permissionControl ? (
                <div className="se-status-bar-actions se-status-bar-permission">
                  {permissionControl}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="se-status-bar-row">
              {rows.idleLabel ? (
                <div className="se-status-bar-copy">
                  <span className="se-status-bar-label">{rows.idleLabel}</span>
                </div>
              ) : (
                <div className="se-status-bar-copy" aria-hidden="true" />
              )}
              {permissionControl ? (
                <div className="se-status-bar-actions se-status-bar-permission">
                  {permissionControl}
                </div>
              ) : null}
            </div>
          )}
          {rows.alertMessage || rows.alertAction ? (
            <div className="se-status-bar-alert">
              {rows.alertMessage ? <span>{rows.alertMessage}</span> : null}
              {rows.alertAction ? (
                <button type="button" onClick={rows.alertAction.onPress}>
                  {rows.alertAction.label}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
