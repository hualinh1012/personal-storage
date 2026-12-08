import type { BrowserParts } from "../driveHost/storageBrowser";
import { PERSONAL_PREFIX } from "../locationPolicy";
import { makeBatchView, type BatchCopy } from "../trash/TrashViews";
import { ARCHIVE_ACTION, RETRIEVE_ACTION, UNARCHIVE_ACTION } from "./actions";

/*
 * The Archived folder's screens (ADR 0022). Like Restore, each reuses Storage
 * Browser's Delete view parts over the selection and confirms before it starts.
 */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Whether any selected item is in a personal folder: Archived is one folder that
 * everyone with the `archive` flag sees, so archiving it shows it to them (#208).
 */
export function fromPersonalFolder(items: readonly unknown[]): boolean {
  return items.some((item) => {
    const key = (item as { key?: unknown } | null | undefined)?.key;
    return typeof key === "string" && key.startsWith(PERSONAL_PREFIX);
  });
}

export const ARCHIVE_COPY: BatchCopy = {
  action: ARCHIVE_ACTION,
  title: "Archive",
  hint: (n) =>
    `${n === 1 ? "This item moves" : "These items move"} to Archived, in deep storage. A file already archived under the same name is never replaced.`,
  start: "Archive",
  confirmTitle: "Archive?",
  confirmMessage: (n, items) =>
    `Archive ${plural(n, "item")}? Archived files take up to 48 hours to retrieve, and are billed for at least 180 days.` +
    (fromPersonalFolder(items) ? " Everyone who can open Archived will see files archived from your folder." : ""),
  done: (c) => `${plural(c.COMPLETE ?? 0, "item")} archived${c.FAILED ? `, ${c.FAILED} not archived` : ""}.`,
};

export const RETRIEVE_COPY: BatchCopy = {
  action: RETRIEVE_ACTION,
  title: "Retrieve",
  hint: () =>
    "Retrieval takes up to 48 hours. Everyone sees Retrieving… in the list, then Available until a date, when Download works. Refresh the list to check.",
  start: "Retrieve",
  confirmTitle: "Retrieve?",
  // Retrieval costs money, so it always asks.
  confirmMessage: (n) => `Retrieve ${plural(n, "item")}? They'll be ready to download in up to 48 hours and stay available for 7 days.`,
  done: (c) => `${plural(c.COMPLETE ?? 0, "item")} asked for${c.FAILED ? `, ${c.FAILED} not` : ""}. Ready in up to 48 hours.`,
};

const DAY = 24 * 60 * 60 * 1000;
/** Deep Archive bills every object for at least this long (ADR 0022). */
export const MINIMUM_DAYS = 180;

/**
 * Whether removing the archived copies may cost an early-deletion charge: a
 * selected file archived less than 180 days ago, or a folder (its files' ages
 * aren't known before the run).
 */
export function mayChargeEarlyDeletion(items: readonly unknown[], now = new Date()): boolean {
  return items.some((item) => {
    const { type, lastModified } = (item ?? {}) as { type?: string; lastModified?: Date };
    if (type === "FOLDER" || !(lastModified instanceof Date)) return true;
    return now.getTime() - lastModified.getTime() < MINIMUM_DAYS * DAY;
  });
}

export const UNARCHIVE_COPY: BatchCopy = {
  action: UNARCHIVE_ACTION,
  title: "Unarchive",
  hint: (n) =>
    `${n === 1 ? "This item goes" : "These items go"} back to where ${n === 1 ? "it was" : "they were"}. Only retrieved files can be unarchived, and a file is never put over one that's already there.`,
  start: "Unarchive",
  confirmTitle: "Unarchive?",
  confirmMessage: (n, items) =>
    `Put ${plural(n, "item")} back where ${n === 1 ? "it was" : "they were"}?` +
    (mayChargeEarlyDeletion(items)
      ? ` Files archived less than ${MINIMUM_DAYS} days ago are still billed for the rest of their ${MINIMUM_DAYS} days (an early-deletion charge).`
      : ""),
  done: (c) => `${plural(c.COMPLETE ?? 0, "item")} unarchived${c.FAILED ? `, ${c.FAILED} not` : ""}.`,
};

/** The Archived folder's views, keyed by the view names its actions use. */
export function makeArchiveViews(parts: BrowserParts) {
  return {
    ArchiveView: makeBatchView(parts, ARCHIVE_COPY),
    RetrieveView: makeBatchView(parts, RETRIEVE_COPY),
    UnarchiveView: makeBatchView(parts, UNARCHIVE_COPY),
  };
}
