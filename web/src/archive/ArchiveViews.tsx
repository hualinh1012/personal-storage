import type { BrowserParts } from "../driveHost/storageBrowser";
import { makeBatchView, type BatchCopy } from "../trash/TrashViews";
import { ARCHIVE_ACTION } from "./actions";

/*
 * The Archived folder's screens (ADR 0022). Like Restore, each reuses Storage
 * Browser's Delete view parts over the selection and confirms before it starts.
 */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const ARCHIVE_COPY: BatchCopy = {
  action: ARCHIVE_ACTION,
  title: "Archive",
  hint: (n) =>
    `${n === 1 ? "This item moves" : "These items move"} to Archived, in deep storage. A file already archived under the same name is never replaced.`,
  start: "Archive",
  confirmTitle: "Archive?",
  confirmMessage: (n) =>
    `Archive ${plural(n, "item")}? Archived files take up to 48 hours to retrieve, and are billed for at least 180 days.`,
  done: (c) => `${plural(c.COMPLETE ?? 0, "item")} archived${c.FAILED ? `, ${c.FAILED} not archived` : ""}.`,
};

/** The Archived folder's views, keyed by the view names its actions use. */
export function makeArchiveViews(parts: BrowserParts) {
  return {
    ArchiveView: makeBatchView(parts, ARCHIVE_COPY),
  };
}
