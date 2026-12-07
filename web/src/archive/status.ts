/**
 * What can be done with each file in the Archived folder (issue #130), from
 * S3's storage class and retrieval status. The listing is the only source:
 * S3 keeps the retrieval on the object (ADR 0022), so there's no database and
 * refreshing the list updates it.
 */
import type { FileStatus } from "../driveHost/feature";
import type { StoredFile } from "../storage/driveStorage";

/** A file's state in the Archived folder. */
export type ArchiveState = { kind: "archived" } | { kind: "retrieving" } | { kind: "available"; until: Date };

/** Storage classes whose objects can't be read until retrieved. */
const ARCHIVE_CLASSES = new Set(["DEEP_ARCHIVE", "GLACIER"]);

/** The state of a listed file, or null when it isn't in an archive class (readable as usual). */
export function archiveState(file: Pick<StoredFile, "storageClass" | "retrieval">): ArchiveState | null {
  if (!file.storageClass || !ARCHIVE_CLASSES.has(file.storageClass)) return null;
  if (file.retrieval?.state === "in-progress") return { kind: "retrieving" };
  if (file.retrieval?.state === "ready") return { kind: "available", until: file.retrieval.until };
  return { kind: "archived" };
}

/** Whether S3 serves the file's bytes now: download, preview and copy work. */
export const isAvailable = (state: ArchiveState | null | undefined): boolean => !state || state.kind === "available";

const untilText = (until: Date) => until.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** What the file list shows next to the name, and whether opening or downloading it is blocked. */
export function statusOf(state: ArchiveState | null | undefined): FileStatus | null {
  if (!state) return null;
  switch (state.kind) {
    case "archived":
      return { text: "Archived", blocked: "Retrieve it first (up to 48 hours)." };
    case "retrieving":
      return { text: "Retrieving…", blocked: "It's being retrieved; this takes up to 48 hours." };
    case "available":
      return { text: `Available until ${untilText(state.until)}` };
  }
}

/** The last listed state of each file in the open Archived folder, by key. */
export interface ArchiveStatusStore {
  /** Replaces what's known about one folder's files. */
  record(files: readonly StoredFile[]): void;
  get(key: string): ArchiveState | null | undefined;
}

export function createArchiveStatusStore(): ArchiveStatusStore {
  let states = new Map<string, ArchiveState | null>();
  return {
    record(files) {
      states = new Map(files.map((f) => [f.key, archiveState(f)]));
    },
    get: (key) => states.get(key),
  };
}
