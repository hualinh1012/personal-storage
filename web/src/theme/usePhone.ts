import { useSyncExternalStore } from "react";

/** The phone layout's breakpoint; the same width as the `@media (max-width: 640px)` block in styles.css. */
export const PHONE_QUERY = "(max-width: 640px)";

function subscribe(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const isPhone = () => typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(PHONE_QUERY).matches;

/** Whether the screen is phone-sized, following resizes and rotation. False where `matchMedia` is missing (tests). */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone, () => false);
}
