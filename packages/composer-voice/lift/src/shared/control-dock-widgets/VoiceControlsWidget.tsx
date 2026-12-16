"use client";

import type { PointerEventHandler, ReactNode } from "react";
import { SemanticIcon, type SemanticIconName } from "./SemanticIcon";

/**
 * THE voice controls: the microphone wheel, the mode rail, and the Voice ID
 * gate. Same restoration as its two neighbours — the body Fire proved in
 * production, hoisted, controlled, drawing nothing it was not handed.
 *
 * The pointer handlers arrive as props on purpose. Push-to-talk's hold
 * lifecycle is *behaviour*, and behaviour moves in its own step; moving half of
 * it with the markup is how a widget ends up owning a state machine nobody can
 * see. The wheel here is exactly as capable as the door driving it.
 */

/** One offered voice mode. A rail with a single option is not offered at all. */
export interface VoiceModeOption {
  id: string;
  /** What the control is called. App-owned copy. */
  label: string;
  icon: SemanticIconName;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** The microphone wheel, fully resolved by the door that owns the session. */
export interface VoiceOrbPresentation {
  /** Glyph of the mode currently in force. */
  icon: SemanticIconName;
  /** The mode itself, for styling that differs per mode. */
  mode: string;
  /** Already-derived: idle · listening · muted · transmitting · unsupported … */
  state: string;
  /** What the control is called right now. App-owned copy. */
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  muted?: boolean;
  transcribing?: boolean;
  onClick?: () => void;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
  onPointerUp?: PointerEventHandler<HTMLButtonElement>;
  onPointerCancel?: PointerEventHandler<HTMLButtonElement>;
  onLostPointerCapture?: PointerEventHandler<HTMLButtonElement>;
}

/** The Voice ID gate's dock toggle, when this surface places it in the dock. */
export interface VoiceIdToggle {
  label: string;
  ariaLabel: string;
  title?: string;
  active: boolean;
  disabled?: boolean;
  onToggle?: () => void;
}

export interface VoiceControlsWidgetProps {
  /** What a screen reader calls this region. App-owned. */
  regionLabel: string;
  orb: VoiceOrbPresentation;
  modes?: readonly VoiceModeOption[];
  /** What the mode rail is called, and what the current mode is named. */
  modeRail?: { label: string; currentLabel: string } | null;
  voiceId?: VoiceIdToggle | null;
  /**
   * The voice settings surface. Still a slot: it is a whole popover with its
   * own device pickers and enrolment flow, and it hoists as its own piece
   * rather than being smuggled in with the dock's markup.
   */
  settingsPanel?: ReactNode;
}

export function VoiceControlsWidget({
  regionLabel,
  orb,
  modes = [],
  modeRail = null,
  voiceId = null,
  settingsPanel,
}: VoiceControlsWidgetProps) {
  // A rail offering ONE choice is not a choice; the room's old dock drew
  // exactly that — a disabled <select> with a single option called "Room" —
  // and it read as a capability. Offer only what the surface has wired, and
  // when that is one, offer none.
  const showModeRail = modes.length > 1 && Boolean(modeRail);

  return (
    <section
      className="se-voice-controls-widget"
      data-layout="mode-stack"
      data-widget-body="voice-controls"
      aria-label={regionLabel}
    >
      <div className="se-voice-settings-control">
        <div className="se-voice-settings-stack">
          {settingsPanel}
          {voiceId ? (
            <button
              type="button"
              className="se-voice-id-dock-toggle"
              aria-label={voiceId.ariaLabel}
              aria-pressed={voiceId.active}
              disabled={voiceId.disabled}
              onClick={voiceId.onToggle}
              title={voiceId.title}
            >
              <span className="se-voice-id-led" aria-hidden="true" />
              <span>{voiceId.label}</span>
            </button>
          ) : null}
        </div>
      </div>

      <button
        type="button"
        className="se-voice-orb"
        data-mode={orb.mode}
        data-state={orb.state}
        data-transcribing={Boolean(orb.transcribing)}
        title={orb.label}
        aria-label={orb.label}
        aria-pressed={orb.pressed}
        disabled={orb.disabled}
        onClick={orb.onClick}
        onPointerDown={orb.onPointerDown}
        onPointerUp={orb.onPointerUp}
        onPointerCancel={orb.onPointerCancel}
        onLostPointerCapture={orb.onLostPointerCapture}
      >
        <span className="se-voice-orb-ticks" aria-hidden="true" />
        <span className="se-voice-orb-face" aria-hidden="true">
          <SemanticIcon name={orb.icon} />
          {orb.muted ? <span className="se-voice-orb-mute-slash" /> : null}
        </span>
      </button>

      <div className="se-voice-mode-control">
        {showModeRail && modeRail ? (
          <div
            className="se-voice-mode-rail"
            role="group"
            aria-label={modeRail.label}
            data-runtime-mode-label={modeRail.currentLabel}
          >
            {modes.map((mode) => (
              <button
                key={mode.id}
                type="button"
                aria-label={mode.label}
                aria-pressed={mode.selected}
                disabled={mode.disabled}
                onClick={mode.onSelect}
              >
                <SemanticIcon name={mode.icon} />
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
