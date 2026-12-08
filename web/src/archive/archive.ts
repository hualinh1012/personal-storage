/**
 * The Archived folder's rules (ADR 0022), over the drive-storage seam
 * (src/storage), so they are tested against the in-memory adapter:
 *
 * - Archive (issue #129) copies a file to `Archived/<its key>` in Deep Archive,
 *   then deletes the original only if the copy worked. Folders archive every
 *   file under them. There is no name stamp: archivers can list their part of
 *   Archived/, so a clash is checked first and refused, never overwritten.
 * - Retrieve (issue #131) asks S3 for a readable copy for 7 days, Bulk tier.
 *   Files already being retrieved, or already available, are skipped with a
 *   note: a second request would change nothing (or only extend the copy).
 * - Unarchive (issue #132) copies a retrieved file back to its original key,
 *   never over an existing file and only where the person can write, then
 *   deletes the archived key. Its version becomes noncurrent and the bucket's
 *   30-day noncurrent rule removes it, so nothing is erased at once.
 */
import { ARCHIVED_PREFIX } from "../locationPolicy";
import { reason, type DriveStorage, type RetrieveOptions } from "../storage/driveStorage";
import { cantWriteMessage, eachFile, type Outcome } from "../trash/trash";

/** The storage operations the Archived folder needs (the drive-storage seam, src/storage). */
export type ArchiveOps = Pick<DriveStorage, "exists" | "copy" | "remove" | "listKeys" | "archiveStatus" | "retrieve">;

/** Bulk: up to about 48 hours, the cheapest tier (ADR 0022); the copy stays readable for 7 days. */
export const RETRIEVAL: RetrieveOptions = { days: 7, tier: "Bulk" };

const COMPLETE: Outcome = { status: "COMPLETE" };
const failed = (message: string): Outcome => ({ status: "FAILED", message });

/** The key a file gets in the Archived folder: its own key under `Archived/`. */
export const archivedKey = (key: string): string => `${ARCHIVED_PREFIX}${key}`;

/** The key an archived file came from, or null when the key isn't a file in the Archived folder. */
export function unarchivedKey(key: string): string | null {
  if (!key.startsWith(ARCHIVED_PREFIX) || key.endsWith("/")) return null;
  const original = key.slice(ARCHIVED_PREFIX.length);
  return original ? original : null;
}

const untilText = (until: Date) => until.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Retrieve: asks S3 for a readable copy of an archived file, or of every file in a folder. */
export function retrieve(key: string, ops: Pick<ArchiveOps, "listKeys" | "archiveStatus" | "retrieve">): Promise<Outcome> {
  return eachFile(
    key,
    ops,
    async (file) => {
      let status;
      try {
        status = await ops.archiveStatus(file);
      } catch (error) {
        return failed(`Couldn't check it (${reason(error)}). Nothing was asked for.`);
      }
      if (status.storageClass !== "DEEP_ARCHIVE" && status.storageClass !== "GLACIER") {
        return failed("It isn't in deep storage, so there's nothing to retrieve.");
      }
      if (status.retrieval?.state === "in-progress") return { status: "COMPLETE", message: "Already being retrieved." };
      if (status.retrieval?.state === "ready") {
        return { status: "COMPLETE", message: `Already retrieved, available until ${untilText(status.retrieval.until)}.` };
      }
      try {
        await ops.retrieve(file, RETRIEVAL);
      } catch (error) {
        return failed(`Couldn't ask for it (${reason(error)}).`);
      }
      return COMPLETE;
    },
    // Folders have nothing to retrieve.
    async () => {},
    "retrieved",
  );
}

/** The message for a file that can't be read yet. */
export const NOT_RETRIEVED = "Retrieve it first (up to 48 hours).";

/**
 * Unarchive: puts a retrieved file (or every file in a folder) back at its
 * original key. `canWriteTo` says whether the person may write there; IAM
 * decides anyway, this just gives a clear message instead of AccessDenied.
 */
export function unarchive(key: string, ops: ArchiveOps, canWriteTo: (key: string) => boolean): Promise<Outcome> {
  return eachFile(
    key,
    ops,
    async (file) => {
      const original = unarchivedKey(file);
      if (!original) return failed("Its original place is unknown.");
      if (!canWriteTo(original)) return failed(cantWriteMessage(original));
      try {
        const status = await ops.archiveStatus(file);
        const archived = status.storageClass === "DEEP_ARCHIVE" || status.storageClass === "GLACIER";
        if (archived && status.retrieval?.state !== "ready") return failed(NOT_RETRIEVED);
        if (await ops.exists(original)) return failed(`A file with this name is already at ${original}.`);
      } catch (error) {
        return failed(`Couldn't check it (${reason(error)}). Nothing was unarchived.`);
      }
      try {
        // Lands in STANDARD; the Intelligent-Tiering rule picks it up (ADR 0013).
        await ops.copy(file, original);
      } catch (error) {
        return failed(`Couldn't unarchive it (${reason(error)}). It's still in Archived.`);
      }
      try {
        // A plain delete: the archived version stays, noncurrent, for 30 days.
        await ops.remove(file);
      } catch (error) {
        return failed(`Unarchived, but couldn't be removed from Archived (${reason(error)}), so it's in both places.`);
      }
      return COMPLETE;
    },
    (placeholder) => ops.remove(placeholder),
    "unarchived",
  );
}

/** Archive: moves a file, or every file in a folder, into the Archived folder in Deep Archive. */
export function archive(key: string, ops: Pick<ArchiveOps, "exists" | "copy" | "remove" | "listKeys">): Promise<Outcome> {
  return eachFile(
    key,
    ops,
    async (file) => {
      const target = archivedKey(file);
      try {
        if (await ops.exists(target)) return failed(`A file with this name is already archived at ${target}.`);
      } catch (error) {
        return failed(`Couldn't check ${target} (${reason(error)}). The file wasn't touched.`);
      }
      try {
        await ops.copy(file, target, { storageClass: "DEEP_ARCHIVE" });
      } catch (error) {
        return failed(`Couldn't archive it (${reason(error)}). The file wasn't touched.`);
      }
      try {
        await ops.remove(file);
      } catch (error) {
        return failed(`Archived, but the original couldn't be removed (${reason(error)}), so it's in both places.`);
      }
      return COMPLETE;
    },
    // Folder placeholders only show empty folders; they go once every file under them has moved.
    (placeholder) => ops.remove(placeholder),
    "archived",
  );
}
