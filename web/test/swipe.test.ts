import { describe, expect, it } from "vitest";
import { axisOf, blockedByScroll, dragOffset, swipeDecision } from "../src/preview/swipe";

const both = { hasPrev: true, hasNext: true };

describe("swipeDecision", () => {
  it("needs 50 px, unless it is a quick flick", () => {
    expect(swipeDecision({ dx: -49, dy: 0, ms: 500 }, both)).toBeUndefined();
    expect(swipeDecision({ dx: -50, dy: 0, ms: 500 }, both)).toBe("next");
    expect(swipeDecision({ dx: 50, dy: 0, ms: 500 }, both)).toBe("prev");
  });

  it("counts a flick from 20 px at 0.3 px/ms", () => {
    expect(swipeDecision({ dx: -20, dy: 0, ms: 60 }, both)).toBe("next"); // 0.33 px/ms
    expect(swipeDecision({ dx: -20, dy: 0, ms: 100 }, both)).toBeUndefined(); // too slow
    expect(swipeDecision({ dx: -19, dy: 0, ms: 10 }, both)).toBeUndefined(); // too short
  });

  it("must be clearly horizontal: |dx| > 1.5 × |dy|", () => {
    expect(swipeDecision({ dx: -90, dy: 60, ms: 200 }, both)).toBeUndefined(); // exactly 1.5
    expect(swipeDecision({ dx: -91, dy: 60, ms: 200 }, both)).toBe("next");
    expect(swipeDecision({ dx: -10, dy: 200, ms: 100 }, both)).toBeUndefined();
  });

  it("does nothing toward a side with no file", () => {
    expect(swipeDecision({ dx: -80, dy: 0, ms: 200 }, { hasPrev: true, hasNext: false })).toBeUndefined();
    expect(swipeDecision({ dx: 80, dy: 0, ms: 200 }, { hasPrev: false, hasNext: true })).toBeUndefined();
    expect(swipeDecision({ dx: 80, dy: 0, ms: 200 }, { hasPrev: true, hasNext: false })).toBe("prev");
  });

  it("copes with a zero duration", () => {
    expect(swipeDecision({ dx: -30, dy: 0, ms: 0 }, both)).toBe("next");
  });
});

describe("axisOf", () => {
  it("stays undecided below 10 px", () => {
    expect(axisOf(9, 0)).toBeUndefined();
    expect(axisOf(0, 9)).toBeUndefined();
  });
  it("decides horizontal or vertical once it has moved", () => {
    expect(axisOf(-12, 2)).toBe("horizontal");
    expect(axisOf(3, 12)).toBe("vertical");
    expect(axisOf(12, 12)).toBe("vertical"); // not clearly horizontal
    expect(axisOf(12, 9)).toBeUndefined(); // diagonal, still short in y
  });
});

describe("dragOffset", () => {
  it("follows the finger, with resistance toward a missing side", () => {
    expect(dragOffset(-40, both)).toBe(-40);
    expect(dragOffset(-100, { hasPrev: true, hasNext: false })).toBeCloseTo(-30);
    expect(dragOffset(100, { hasPrev: false, hasNext: true })).toBeCloseTo(30);
    expect(dragOffset(100, { hasPrev: true, hasNext: false })).toBe(100);
  });
});

describe("blockedByScroll", () => {
  const box = (scrollLeft: number) => ({ scrollLeft, scrollWidth: 500, clientWidth: 200 });
  it("is never blocked with nothing scrollable", () => {
    expect(blockedByScroll([], -50)).toBe(false);
    expect(blockedByScroll([], 50)).toBe(false);
  });
  it("blocks a swipe left while it can scroll right, and a swipe right while it can scroll left", () => {
    expect(blockedByScroll([box(0)], -50)).toBe(true);
    expect(blockedByScroll([box(0)], 50)).toBe(false); // at the left edge
    expect(blockedByScroll([box(100)], -50)).toBe(true);
    expect(blockedByScroll([box(100)], 50)).toBe(true);
    expect(blockedByScroll([box(300)], -50)).toBe(false); // at the right edge
    expect(blockedByScroll([box(300)], 50)).toBe(true);
  });
  it("is blocked when any element on the way can scroll", () => {
    expect(blockedByScroll([box(300), box(0)], -50)).toBe(true);
  });
});
