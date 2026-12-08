import { defaultActionConfigs } from "@aws-amplify/ui-react-storage/browser";
import type { DriveFeature, ListHandler } from "../driveHost/feature";
import { ARCHIVED_PREFIX } from "../locationPolicy";
import type { DriveStorage } from "../storage/driveStorage";
import { makeArchiveActions, type ArchiveDeps } from "./actions";
import { makeArchiveViews } from "./ArchiveViews";
import { createArchiveStatusStore, isAvailable, statusOf, type ArchiveStatusStore } from "./status";

/** The note above the Archived folder's list. */
export const ARCHIVED_NOTE =
  "Files here are in deep storage. Retrieving one takes up to 48 hours; it then stays downloadable for 7 days.";

/**
 * Lists an Archived folder through the drive storage too, for each file's
 * storage class and retrieval (Storage Browser's own listing has neither). A
 * failed status listing leaves the folder listed, with no statuses.
 */
export function withArchiveStatus(storage: Pick<DriveStorage, "listFolder">, store: ArchiveStatusStore) {
  return (handler: ListHandler): ListHandler =>
    async (input) => {
      if (!input.prefix.startsWith(ARCHIVED_PREFIX) || input.prefix === ARCHIVED_PREFIX) return handler(input);
      const [listed, files] = await Promise.all([handler(input), storage.listFolder(input.prefix).then((l) => l.files, () => null)]);
      if (files) store.record(files);
      return listed;
    };
}

type Selected = { key: string; type?: string }[] | undefined;

/** A folder in Archived/ may hold files that aren't retrieved, so only files are downloaded there. */
const downloadable = (item: { key: string; type?: string }, store: ArchiveStatusStore) =>
  item.key.startsWith(ARCHIVED_PREFIX) ? item.type !== "FOLDER" && isAvailable(store.get(item.key)) : true;

/** Storage Browser's Download, disabled while any selected file isn't retrieved (S3 would refuse it). */
function downloadUnlessArchived(store: ArchiveStatusStore) {
  const base = defaultActionConfigs.download;
  return {
    ...base,
    actionListItem: {
      ...base.actionListItem,
      disable: (selected?: Selected) =>
        !selected || selected.length === 0 || selected.some((item) => !downloadable(item, store)),
    },
  };
}

/**
 * The Archived folder (ADR 0022): Archive in the shared drive and the person's
 * own folder; in Archived/, each file's status (#130), with Download and
 * opening blocked until it's retrieved. Its top level is listed from S3 like
 * any folder: everyone with `archive` may list all of `Archived/` (#208).
 */
export function archiveFeature(deps: ArchiveDeps & { storage: Pick<DriveStorage, "listFolder"> }): DriveFeature {
  const store = createArchiveStatusStore();
  return {
    name: "archive",
    defaultActions: { download: downloadUnlessArchived(store) },
    customActions: makeArchiveActions(deps),
    views: (parts) => makeArchiveViews(parts),
    wrapList: withArchiveStatus(deps.storage, store),
    fileStatus: (key) => (key.startsWith(ARCHIVED_PREFIX) ? statusOf(store.get(key)) : null),
    note: (host) => (host.policy.kind === "archived" ? ARCHIVED_NOTE : null),
  };
}
