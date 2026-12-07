import type { DriveFeature } from "../driveHost/feature";
import { makeArchiveActions, type ArchiveDeps } from "./actions";
import { makeArchiveViews } from "./ArchiveViews";

/**
 * The Archived folder's actions (ADR 0022): Archive in the shared drive and the
 * person's own folder. Its top level is listed by `archivedFolderFeature`.
 */
export function archiveFeature(deps: ArchiveDeps): DriveFeature {
  return {
    name: "archive",
    customActions: makeArchiveActions(deps),
    views: (parts) => makeArchiveViews(parts),
  };
}
