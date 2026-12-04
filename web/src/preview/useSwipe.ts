import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { axisOf, blockedByScroll, dragOffset, swipeDecision, VIDEO_CONTROLS_PX, type ScrollBox } from "./swipe";

/** Controls a swipe must never start on: the PDF pager, buttons, sliders. */
const CONTROLS = 'button, a, input, select, textarea, [role="slider"]';

interface Gesture {
  id: number;
  x: number;
  y: number;
  t: number;
  /** Decided to be a horizontal swipe: the content follows the finger. */
  committed: boolean;
}

/** Elements from the touch target up to the content that scroll sideways. */
function scrollChain(target: Element, root: Element): ScrollBox[] {
  const chain: ScrollBox[] = [];
  for (let el: Element | null = target; el; el = el === root ? null : el.parentElement) {
    const overflow = getComputedStyle(el).overflowX;
    if (overflow === "auto" || overflow === "scroll") chain.push(el);
  }
  return chain;
}

/**
 * A one-finger horizontal swipe on the viewer's content: left → Next, right → Previous.
 * Touch only. Returns the handlers to spread on the content, how far the content is
 * dragged, and whether a finger is on it (no animation then). The gesture state lives in
 * refs only the handlers touch.
 */
export function useSwipe({ onPrev, onNext, hasPrev, hasNext }: { onPrev: () => void; onNext: () => void; hasPrev: boolean; hasNext: boolean }) {
  const gesture = useRef<Gesture | undefined>(undefined);
  const touches = useRef(new Set<number>());
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const sides = { hasPrev, hasNext };

  const snapBack = () => {
    gesture.current = undefined;
    setOffset(0);
    setDragging(false);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType !== "touch") return;
    touches.current.add(e.pointerId);
    if (touches.current.size > 1) {
      // A second finger (pinch): drop the gesture; the remaining finger can't start one.
      if (gesture.current) snapBack();
      return;
    }
    gesture.current = undefined;
    if ((window.visualViewport?.scale ?? 1) > 1) return; // zoomed in: the photo pans
    const target = e.target as Element;
    if (target.closest(CONTROLS)) return;
    if (target instanceof HTMLVideoElement && target.getBoundingClientRect().bottom - e.clientY < VIDEO_CONTROLS_PX) return;
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, committed: false };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.committed) {
      const axis = axisOf(dx, dy);
      if (!axis) return;
      if (axis === "vertical" || blockedByScroll(scrollChain(e.target as Element, e.currentTarget), dx)) {
        gesture.current = undefined; // the browser scrolls; we never preventDefault
        return;
      }
      g.committed = true;
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // The pointer is already gone; the gesture ends on its own.
      }
      setDragging(true);
    }
    setOffset(dragOffset(dx, sides));
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    gesture.current = undefined;
    const result = g.committed ? swipeDecision({ dx: e.clientX - g.x, dy: e.clientY - g.y, ms: e.timeStamp - g.t }, sides) : undefined;
    if (result) {
      // The file changes: no animation. `dragging` stays on until the next gesture commits or snaps.
      setOffset(0);
      if (result === "next") onNext();
      else onPrev();
    } else snapBack();
  };

  const onPointerCancel = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    if (gesture.current?.id === e.pointerId) snapBack();
  };

  return { handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }, offset, dragging };
}
