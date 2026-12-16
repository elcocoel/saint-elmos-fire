import type { CSSProperties } from "react";

export interface VoiceSignalIndicatorProps {
  active: boolean;
  speaking: boolean;
  level: number;
  body: number;
  presence: number;
  transient: number;
  trail?: readonly number[];
  form?: "bloom" | "thread" | "array" | "flow";
  label?: string;
  voiceId?: VoiceIdGatePresentation;
}

export interface VoiceIdGatePresentation {
  active: boolean;
  strategy: string | null;
  similarity: number | null;
  threshold: number | null;
  accepted: boolean;
}

type VoiceSignalStyle = CSSProperties & {
  "--voice-signal-center": number;
  "--voice-signal-body": number;
  "--voice-signal-presence": number;
  "--voice-signal-transient": number;
  "--voice-signal-flow-opacity": number;
};

type VoiceThreadPoint = Readonly<{ x: number; y: number }>;
type VoiceArraySampleStyle = CSSProperties & { "--voice-array-scale": number };
type VoiceIdIndicatorStyle = CSSProperties & {
  "--voice-id-approach": number;
  "--voice-id-headroom": number;
};
type VoiceIdFeedback = Readonly<{
  verdict: "protected" | "rejecting" | "accepted";
  reading: "none" | "below" | "above";
  approach: number;
  headroom: number;
  label: string;
}>;

const clampUnit = (value: number): number => Math.max(0, Math.min(1, value));
const renderScale = (value: number): number => 0.22 + clampUnit(value) * 0.78;
const renderAmplitude = (value: number, range: number): number => clampUnit(value) * range;
const point = (x: number, y: number): VoiceThreadPoint => ({ x, y });
const coordinate = (value: number): string => value.toFixed(2).replace(/\.00$/, "");
const VOICE_ID_APPROACH_RANGE = 0.5;
const VOICE_ID_HEADROOM_RANGE = 0.25;

export function buildVoiceIdFeedback(
  voiceId?: VoiceIdGatePresentation,
): VoiceIdFeedback | null {
  if (!voiceId?.active) return null;
  if (voiceId.similarity === null || voiceId.threshold === null) {
    return {
      verdict: "protected",
      reading: "none",
      approach: 0,
      headroom: 0,
      label: "Voice ID protected; no current gate reading",
    };
  }
  if (voiceId.accepted) {
    return {
      verdict: "accepted",
      reading: "above",
      approach: 1,
      headroom: clampUnit(
        (voiceId.similarity - voiceId.threshold) / VOICE_ID_HEADROOM_RANGE,
      ),
      label: "Voice ID gate cleared",
    };
  }
  return {
    verdict: "rejecting",
    reading: "below",
    approach: clampUnit(
      1 - (voiceId.threshold - voiceId.similarity) / VOICE_ID_APPROACH_RANGE,
    ),
    headroom: 0,
    label: "Voice ID gate not cleared",
  };
}

/** Smooth a short signal contour without inventing any motion between frames. */
export function buildVoiceThreadPath({
  active,
  level,
  body,
  presence,
  transient,
}: Pick<VoiceSignalIndicatorProps, "active" | "level" | "body" | "presence" | "transient">): string {
  const enabled = active ? 1 : 0;
  const center = renderAmplitude(level * enabled, 6.5);
  const bodyArc = renderAmplitude(body * enabled, 5.25);
  const presenceArc = renderAmplitude(presence * enabled, 3.75);
  const onset = renderAmplitude(transient * enabled, 1.5);
  const points = [
    point(1, 10),
    point(7, 10 + presenceArc + onset),
    point(15, 10 - bodyArc),
    point(24, 10 + center),
    point(33, 10 - bodyArc * 0.82 - onset * 0.35),
    point(41, 10 + presenceArc * 0.78),
    point(47, 10),
  ];

  return points.slice(0, -1).reduce((path, current, index) => {
    const previous = points[Math.max(0, index - 1)];
    const next = points[index + 1];
    const following = points[Math.min(points.length - 1, index + 2)];
    const firstControl = point(
      current.x + (next.x - previous.x) / 6,
      current.y + (next.y - previous.y) / 6,
    );
    const secondControl = point(
      next.x - (following.x - current.x) / 6,
      next.y - (following.y - current.y) / 6,
    );

    return `${path} C ${coordinate(firstControl.x)} ${coordinate(firstControl.y)}, ${coordinate(secondControl.x)} ${coordinate(secondControl.y)}, ${coordinate(next.x)} ${coordinate(next.y)}`;
  }, `M ${coordinate(points[0].x)} ${coordinate(points[0].y)}`);
}

/** Project the same four signal facts into a wider, symmetric instrument readout. */
export function buildVoiceArrayScales({
  active,
  level,
  body,
  presence,
  transient,
}: Pick<VoiceSignalIndicatorProps, "active" | "level" | "body" | "presence" | "transient">): number[] {
  const enabled = active ? 1 : 0;
  const center = clampUnit(level * enabled);
  const bodyEnergy = clampUnit(body * enabled);
  const presenceEnergy = clampUnit(presence * enabled);
  const onsetEnergy = clampUnit(transient * enabled);
  const samples = [
    presenceEnergy * 0.34,
    presenceEnergy * 0.58 + onsetEnergy * 0.18,
    presenceEnergy * 0.78,
    bodyEnergy * 0.48 + presenceEnergy * 0.14,
    bodyEnergy * 0.74,
    center * 0.76 + bodyEnergy * 0.16,
    center,
    center * 0.76 + bodyEnergy * 0.16,
    bodyEnergy * 0.74,
    bodyEnergy * 0.48 + presenceEnergy * 0.14,
    presenceEnergy * 0.78,
    presenceEnergy * 0.58 + onsetEnergy * 0.18,
    presenceEnergy * 0.34,
  ];

  return samples.map((sample) => 0.08 + clampUnit(sample) * 0.92);
}

export function buildVoiceFlowPoints(trail: readonly number[]): VoiceThreadPoint[] {
  const samples = trail.length > 1 ? trail : [0, 0];
  const finalIndex = samples.length - 1;
  const datum = 16;
  return samples.map((sample, index) => {
    const progress = index / finalIndex;
    const lifecycle = Math.sin(Math.PI * progress);
    const polarity = Math.sin(Math.PI * progress * 4);
    return point(
      4 + progress * 152,
      datum - clampUnit(sample) * lifecycle * polarity * 13,
    );
  });
}

export function buildVoiceFlowOpacity(trail: readonly number[]): number {
  const peak = trail.reduce((maximum, sample) => Math.max(maximum, clampUnit(sample)), 0);
  return clampUnit(peak * 1.6);
}

function buildVoiceFlowPath(points: readonly VoiceThreadPoint[]): string {
  return points.slice(0, -1).reduce((path, current, index) => {
    const previous = points[Math.max(0, index - 1)];
    const next = points[index + 1];
    const following = points[Math.min(points.length - 1, index + 2)];
    const firstControl = point(
      current.x + (next.x - previous.x) / 6,
      current.y + (next.y - previous.y) / 6,
    );
    const secondControl = point(
      next.x - (following.x - current.x) / 6,
      next.y - (following.y - current.y) / 6,
    );
    return `${path} C ${coordinate(firstControl.x)} ${coordinate(firstControl.y)}, ${coordinate(secondControl.x)} ${coordinate(secondControl.y)}, ${coordinate(next.x)} ${coordinate(next.y)}`;
  }, `M ${coordinate(points[0].x)} ${coordinate(points[0].y)}`);
}

/** A neutral projection of already-derived microphone energy. */
export function VoiceSignalIndicator({
  active,
  speaking,
  level,
  body,
  presence,
  transient,
  trail = [],
  form = "bloom",
  label = "Microphone input",
  voiceId,
}: VoiceSignalIndicatorProps) {
  const enabled = active ? 1 : 0;
  const style: VoiceSignalStyle = {
    "--voice-signal-center": renderScale(level * enabled),
    "--voice-signal-body": renderScale(body * enabled),
    "--voice-signal-presence": renderScale(presence * enabled),
    "--voice-signal-transient": renderScale(transient * enabled),
    "--voice-signal-flow-opacity": buildVoiceFlowOpacity(trail) * enabled,
  };
  const threadPath = buildVoiceThreadPath({ active, level, body, presence, transient });
  const arrayScales = buildVoiceArrayScales({ active, level, body, presence, transient });
  const flowPoints = buildVoiceFlowPoints(trail);
  const flowPath = buildVoiceFlowPath(flowPoints);
  const voiceIdFeedback = buildVoiceIdFeedback(voiceId);
  const voiceIdProps = voiceIdFeedback
    ? { "data-voice-id-verdict": voiceIdFeedback.verdict }
    : {};

  return (
    <span
      className="se-voice-signal-indicator"
      data-voice-signal={form}
      data-active={active ? "true" : "false"}
      data-speaking={speaking ? "true" : "false"}
      role="img"
      aria-label={voiceIdFeedback ? `${label}. ${voiceIdFeedback.label}` : label}
      style={style}
      {...voiceIdProps}
    >
      {form === "bloom" ? (
        <>
          <i aria-hidden="true" />
          <i aria-hidden="true" />
          <i aria-hidden="true" />
          <i aria-hidden="true" />
          <i aria-hidden="true" />
        </>
      ) : form === "thread" ? (
        <svg className="se-voice-signal-thread" viewBox="0 0 48 20" aria-hidden="true">
          <path className="se-voice-signal-thread__glow" d={threadPath} />
          <path className="se-voice-signal-thread__line" d={threadPath} />
          <path className="se-voice-signal-thread__rest" d="M 1 10 L 47 10" />
        </svg>
      ) : form === "array" ? (
        <svg className="se-voice-signal-array" viewBox="0 0 128 28" aria-hidden="true">
          <line className="se-voice-signal-array__datum" x1="4" y1="14" x2="124" y2="14" />
          {arrayScales.map((scale, index) => {
            const x = 8 + index * (112 / (arrayScales.length - 1));
            const sampleStyle: VoiceArraySampleStyle = { "--voice-array-scale": scale };
            return (
              <line
                className={`se-voice-signal-array__sample${index === 6 ? " se-voice-signal-array__sample--center" : ""}`}
                key={x}
                x1={x}
                y1="3"
                x2={x}
                y2="25"
                style={sampleStyle}
              />
            );
          })}
        </svg>
      ) : (
        <svg className="se-voice-signal-flow" viewBox="0 0 160 32" aria-hidden="true">
          <defs>
            <linearGradient id="se-voice-signal-flow-stroke" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0" />
              <stop offset="25%" stopColor="currentColor" stopOpacity="1" />
              <stop offset="75%" stopColor="currentColor" stopOpacity="1" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <line className="se-voice-signal-flow__datum" x1="4" y1="16" x2="156" y2="16" />
          {flowPoints.map((flowPoint) => (
            <line
              className="se-voice-signal-flow__sample"
              key={flowPoint.x}
              x1={flowPoint.x}
              y1={flowPoint.y}
              x2={flowPoint.x}
              y2="16"
            />
          ))}
          <path className="se-voice-signal-flow__path" d={flowPath} />
        </svg>
      )}
      {voiceIdFeedback ? (
        <span
          className="se-voice-id-indicator"
          data-voice-id-indicator="true"
          data-reading={voiceIdFeedback.reading}
          aria-hidden="true"
          style={{
            "--voice-id-approach": voiceIdFeedback.approach,
            "--voice-id-headroom": voiceIdFeedback.headroom,
          } as VoiceIdIndicatorStyle}
        >
          <span className="se-voice-id-indicator__label" aria-hidden="true">ID</span>
          {voiceIdFeedback.reading === "none" ? (
            <span className="se-voice-id-indicator__protected" aria-hidden="true" />
          ) : (
            <span className="se-voice-id-indicator__gauge" data-voice-id-gauge="true" aria-hidden="true">
              <span className="se-voice-id-indicator__lane se-voice-id-indicator__lane--approach">
                <span />
              </span>
              <span className="se-voice-id-indicator__threshold" />
              <span className="se-voice-id-indicator__lane se-voice-id-indicator__lane--headroom">
                <span />
              </span>
            </span>
          )}
        </span>
      ) : null}
    </span>
  );
}
