/*
 * The viewer's swipe rules, as plain functions of numbers (no DOM), so they can be tested
 * apart from the pointer events. `useSwipe.ts` feeds them.
 */

/** Horizontal distance that always counts as a swipe. */
export const SWIPE_MIN_PX = 50;
/** A quick flick counts from this distance… */
export const FLICK_MIN_PX = 20;
/** …when it is at least this fast. */
export const FLICK_MIN_PX_PER_MS = 0.3;
/** A move is horizontal when |dx| is more than this times |dy|. */
export const AXIS_RATIO = 1.5;
/** Movement before the direction is decided. */
export const AXIS_SLOP_PX = 10;
/** A swipe starting this close to a video's bottom edge is on its controls. */
export const VIDEO_CONTROLS_PX = 64;
/** How much of the finger's move the content follows toward a side with no file. */
export const EDGE_RESISTANCE = 0.3;

export interface Sides {
  hasPrev: boolean;
  hasNext: boolean;
}

export interface Move {
  dx: number;
  dy: number;
  /** Milliseconds since the finger went down. */
  ms: number;
}

const isHorizontal = (dx: number, dy: number) => Math.abs(dx) > AXIS_RATIO * Math.abs(dy);

/** Which way the gesture goes, once it has moved enough to tell; `undefined` while undecided. */
export function axisOf(dx: number, dy: number): "horizontal" | "vertical" | undefined {
  if (isHorizontal(dx, dy) && Math.abs(dx) >= AXIS_SLOP_PX) return "horizontal";
  if (Math.abs(dy) >= AXIS_SLOP_PX && !isHorizontal(dx, dy)) return "vertical";
  return undefined;
}

/** Left is Next, right is Previous; `undefined` when it isn't a swipe or that side has no file. */
export function swipeDecision({ dx, dy, ms }: Move, { hasPrev, hasNext }: Sides): "next" | "prev" | undefined {
  if (!isHorizontal(dx, dy)) return undefined;
  const distance = Math.abs(dx);
  const flick = distance >= FLICK_MIN_PX && distance / Math.max(ms, 1) >= FLICK_MIN_PX_PER_MS;
  if (distance < SWIPE_MIN_PX && !flick) return undefined;
  if (dx < 0) return hasNext ? "next" : undefined;
  return hasPrev ? "prev" : undefined;
}

/** How far the content follows the finger: all of it, or a fraction toward a missing side. */
export function dragOffset(dx: number, { hasPrev, hasNext }: Sides): number {
  const missing = dx < 0 ? !hasNext : !hasPrev;
  return missing ? dx * EDGE_RESISTANCE : dx;
}

export interface ScrollBox {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}

/** True when an element on the way can still scroll sideways in the swipe's direction. */
export function blockedByScroll(chain: ScrollBox[], dx: number): boolean {
  return chain.some((el) => (dx < 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0));
}
