import { useRef } from "react";
import { idOfItem, keyOfItem } from "./storageBrowser";

/**
 * The data of a Storage Browser view's tasks, as an array that keeps its
 * identity while the selected items stay the same. Views that run a custom
 * action over another view's selection (Move over Copy's, Restore and Delete
 * permanently over Delete's) pass this to `useAction`: the tasks array is new on
 * every render, and `useAction` resets its own tasks whenever `items` changes,
 * which re-renders, which makes new tasks again: "Maximum update depth exceeded".
 */
export function useStableItems<T extends { data: unknown }>(tasks: readonly T[]): unknown[] {
  const ref = useRef<{ key: string; items: unknown[] }>({ key: "", items: [] });
  const items = tasks.map((t) => t.data);
  // Both: Copy's tasks keep their id but change key when the destination changes.
  const key = items.map((d) => `${idOfItem(d) ?? ""}|${keyOfItem(d) ?? ""}`).join("\n");
  // Reading and writing the ref while rendering is the point: the array must
  // keep its identity across renders without a re-render to store it, or
  // useAction resets and loops (see above). Allowed on purpose (#84).
  // oxlint-disable-next-line react/refs
  if (key !== ref.current.key) ref.current = { key, items };
  // oxlint-disable-next-line react/refs
  return ref.current.items;
}
