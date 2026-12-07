import type { Access } from "../access";
import type { DriveFeature, ListHandler } from "../driveHost/feature";
import { ARCHIVED_PREFIX, archivedFolders } from "../locationPolicy";
import type { DriveStorage } from "../storage/driveStorage";

/*
 * The Archived folder's top level (issue #127, ADR 0022). IAM lets nobody list
 * `Archived/` itself: it would show every personal part's email. So the top
 * level is listed here, from the Location policy (the shared part, and the
 * person's own part), and S3 is listed only from inside a part.
 */

/** Storage Browser's listing with the Archived folder's top level answered without S3. */
export function archivedTopLevel(email: string, access: Access) {
  return (handler: ListHandler): ListHandler =>
    async (input) => {
      if (input.prefix !== ARCHIVED_PREFIX) return handler(input);
      if (input.options?.exclude === "FOLDER") return { items: [] };
      return { items: archivedFolders(email, access).map((key) => ({ key, id: key, type: "FOLDER" as const })) };
    };
}

/** The drive storage with the Archived folder's top level answered the same way (the pager counts through it). */
export function withArchivedTopLevel<S extends Pick<DriveStorage, "listFolder">>(storage: S, email: string, access: Access): S {
  return {
    ...storage,
    listFolder: (prefix: string) =>
      prefix === ARCHIVED_PREFIX ? Promise.resolve({ files: [], folders: archivedFolders(email, access) }) : storage.listFolder(prefix),
  };
}

/** Lists the Archived folder's top level. Listed before the pager, so the pager sees these rows. */
export function archivedFolderFeature(email: string, access: Access): DriveFeature {
  return { name: "archivedFolder", wrapList: archivedTopLevel(email, access) };
}
