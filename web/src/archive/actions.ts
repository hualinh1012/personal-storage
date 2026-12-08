/**
 * Storage Browser actions for the Archived folder (ADR 0022). Which ones show
 * where comes from the Location policy (web/src/locationPolicy.ts):
 * - where the person can `archive` (Global/ for writers, their own folder, with `archive`): Archive.
 * - where they can `retrieve` (anywhere in Archived/, for writers): Retrieve.
 * - where they can `unarchive` (in Archived/, where an original place is writable): Unarchive.
 */
import { shownWhere } from "../locationPolicy";
import type { Outcome } from "../trash/trash";
import { archive, retrieve, unarchive, type ArchiveOps } from "./archive";

export interface ArchiveDeps {
  /** The drive storage as the signed-in person (S3 in the app, the in-memory drive in the playground). */
  storage: ArchiveOps;
  /** Whether the signed-in person may write at a key (`canWriteAt` in locationPolicy); Unarchive checks it to explain a refusal. */
  canWriteTo(key: string): boolean;
}

export const ARCHIVE_ACTION = "archive";
export const RETRIEVE_ACTION = "retrieve";
export const UNARCHIVE_ACTION = "unarchive";

type HandlerInput = { data: { key: string } };

/** A rule's outcome as a Storage Browser task result; a COMPLETE note (a skipped file) keeps its message. */
export const run = (work: Promise<Outcome>) => ({
  result: work.then(
    (o) => o,
    (error: unknown) => ({ status: "FAILED" as const, message: error instanceof Error ? error.message : String(error) }),
  ),
});

const noSelection = (selected?: unknown[]) => !selected || selected.length === 0;

export function makeArchiveActions(deps: ArchiveDeps) {
  return {
    [ARCHIVE_ACTION]: {
      viewName: "ArchiveView" as const,
      actionListItem: {
        icon: "archive" as const,
        label: "Archive",
        disable: noSelection,
        ...shownWhere("archive"),
      },
      handler: ({ data }: HandlerInput) => run(archive(data.key, deps.storage)),
    },
    [RETRIEVE_ACTION]: {
      viewName: "RetrieveView" as const,
      actionListItem: {
        icon: "retrieve" as const,
        label: "Retrieve",
        disable: noSelection,
        ...shownWhere("retrieve"),
      },
      handler: ({ data }: HandlerInput) => run(retrieve(data.key, deps.storage)),
    },
    [UNARCHIVE_ACTION]: {
      viewName: "UnarchiveView" as const,
      actionListItem: {
        icon: "unarchive" as const,
        label: "Unarchive",
        disable: noSelection,
        ...shownWhere("unarchive"),
      },
      handler: ({ data }: HandlerInput) => run(unarchive(data.key, deps.storage, deps.canWriteTo)),
    },
  };
}
