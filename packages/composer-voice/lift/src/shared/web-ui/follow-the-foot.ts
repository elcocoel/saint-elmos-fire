'use client';

/**
 * FOLLOW THE FOOT — with consent.
 *
 * Every live surface that grows downward wants the same thing: keep the newest
 * words in front of the person, and get out of the way the moment they are
 * reading something else. Three transcript surfaces each grew their own version
 * of it, all three identical and all three wrong in the same way:
 *
 * ```
 * useEffect(() => {
 *   bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
 * }, [turns, ...]);
 * ```
 *
 * `turns` is a NEW ARRAY on every token, so every delta of every reply started
 * a fresh smooth-scroll animation — and there was no at-bottom guard and no
 * escape. Scrolling up during a stream was a fight the operator lost, once per
 * token. That motion is what turned every other temporal defect into visible
 * chaos, so it is fixed once, here, rather than three times.
 *
 * THE POLICY, in three sentences:
 *
 *  1. New content is followed only while the operator is AT the foot. "At" is a
 *     threshold, not an equality — a viewport a few pixels off the bottom
 *     (sub-pixel layout, a fractional zoom, an image settling) is still someone
 *     watching the live edge.
 *  2. Scrolling away disengages, and nothing argues. The browser's own scroll
 *     event is the only thing that ever changes the answer, so the operator's
 *     hand is the authority on where they are looking.
 *  3. Coming back to the foot re-engages. There is no dismissal to undo and no
 *     control to find — returning IS the consent.
 *
 * And one thing it is NOT: an animation. The follow assigns a position. A
 * thousand-token reply is one continuous read, not a thousand interrupted
 * glides, and `prefers-reduced-motion` has nothing left to object to.
 *
 * Why the container and not a sentinel: `scrollIntoView` scrolls EVERY ancestor
 * scroll container, so a transcript inside a scrollable page moved the page
 * too. Owning the viewport means the same element answers "where are you?" and
 * receives "go to the foot" — one element, one authority.
 */

import { useCallback, useEffect, useRef } from 'react';

/**
 * How near the bottom still counts as "at the foot", in CSS pixels.
 *
 * Roughly one line of prose. Big enough that sub-pixel layout, a fractional
 * browser zoom, or a late-loading image cannot silently disengage the follow;
 * small enough that it cannot be reached by someone who has actually scrolled
 * up to read.
 */
export const FOOT_THRESHOLD_PX = 64;

/** The three numbers a scroll container answers about itself. */
export type ScrollMetrics = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
};

/** How far the live edge is below the bottom of the viewport. Never negative:
 *  an over-scrolled (rubber-banding) container is at the foot, not past it. */
export function distanceFromFoot(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);
}

/**
 * Is this viewport watching the live edge?
 *
 * A container with nothing to scroll (`scrollHeight <= clientHeight`) is
 * trivially at the foot — a short transcript must not open disengaged and then
 * refuse to follow its own first reply.
 */
export function isAtFoot(metrics: ScrollMetrics, threshold = FOOT_THRESHOLD_PX): boolean {
  return distanceFromFoot(metrics) <= threshold;
}

export type FollowTheFootOptions = {
  /**
   * The facts whose change means "there is new content". Compared by identity,
   * exactly as an effect dependency list is.
   */
  signals: readonly unknown[];
  /**
   * WHICH stream this viewport is showing — a conversation key, a room id, a
   * session scope. Consent belongs to the transcript, not to the DOM node: a
   * scroll container is reused across navigations, so without this, opening a
   * conversation you had never scrolled would inherit the disengagement you
   * left behind in the last one. A change re-engages and lands at the foot,
   * which is where opening a conversation has always put you.
   */
  anchorKey?: string | null;
  /** Override the at-foot threshold. Surfaces with unusual row heights only. */
  threshold?: number;
};

/**
 * Bind one scroll viewport to the follow policy.
 *
 * Returns the ref to put on the SCROLLING element itself — the one with
 * `overflow-y: auto` — not on a sentinel inside it.
 */
export function useFollowTheFoot<T extends HTMLElement>(
  options: FollowTheFootOptions,
): (node: T | null) => void {
  const { signals, anchorKey = null, threshold = FOOT_THRESHOLD_PX } = options;

  const nodeRef = useRef<T | null>(null);
  /** Engaged until the operator says otherwise. Opening a transcript at its
   *  foot is the behaviour every door has always had. */
  const followingRef = useRef(true);
  const detachRef = useRef<(() => void) | null>(null);

  const toFoot = useCallback(() => {
    const node = nodeRef.current;
    if (!node) return;
    // A position, not an animation. Over-assigning is how the platform spells
    // "the bottom"; the browser clamps it.
    node.scrollTop = node.scrollHeight;
  }, []);

  /**
   * A callback ref, because the viewport must be listened to from the moment it
   * exists. A `useEffect` that reads `ref.current` runs after the first paint,
   * which is one frame of unobserved scrolling — and for a surface that mounts
   * already scrolled (a restored transcript), one frame is enough to record the
   * wrong answer.
   */
  const attach = useCallback((node: T | null) => {
    detachRef.current?.();
    detachRef.current = null;
    nodeRef.current = node;
    if (!node) return;
    // THE ONLY THING THAT EVER CHANGES THE ANSWER. Content growing does not
    // fire `scroll` — scrollTop is unchanged — so a stream can never talk this
    // door out of following, and it can never talk it into following either.
    const onScroll = () => {
      followingRef.current = isAtFoot(node, threshold);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    detachRef.current = () => node.removeEventListener('scroll', onScroll);
    if (followingRef.current) node.scrollTop = node.scrollHeight;
  }, [threshold]);

  useEffect(() => () => {
    detachRef.current?.();
    detachRef.current = null;
  }, []);

  // A different transcript is a different question. Re-engaging here rather
  // than in the growth effect keeps "the operator navigated" and "the reply
  // grew" as two separate facts, which is the distinction the old single
  // dependency array could not make.
  useEffect(() => {
    followingRef.current = true;
    toFoot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorKey]);

  useEffect(() => {
    if (!followingRef.current) return;
    toFoot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, signals);

  return attach;
}
