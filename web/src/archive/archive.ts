/**
 * The Archived folder's rules (ADR 0022), over the drive-storage seam
 * (src/storage), so they are tested against the in-memory adapter:
 *
 * - Archive (issue #129) copies a file to `Archived/<its key>` in Deep Archive,
 *   then deletes the original only if the copy worked. Folders archive every
 *   file under them. There is no name stamp: archivers can list their part of
 *   Archived/, so a clash is checked first and refused, never overwritten.
 */
import { ARCHIVED_PREFIX } from "../locationPolicy";
import { reason, type DriveStorage } from "../storage/driveStorage";
import { eachFile, type Outcome } from "../trash/trash";

/** The storage operations the Archived folder needs (the drive-storage seam, src/storage). */
export type ArchiveOps = Pick<DriveStorage, "exists" | "copy" | "remove" | "listKeys">;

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

/** Archive: moves a file, or every file in a folder, into the Archived folder in Deep Archive. */
export function archive(key: string, ops: ArchiveOps): Promise<Outcome> {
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
