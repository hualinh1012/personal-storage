/**
 * Storage Browser actions for the Archived folder (ADR 0022). Which ones show
 * where comes from the Location policy (web/src/locationPolicy.ts):
 * - where the person can `archive` (Global/ for writers, their own folder): Archive.
 */
import { shownWhere } from "../locationPolicy";
import type { Outcome } from "../trash/trash";
import { archive, type ArchiveOps } from "./archive";

export interface ArchiveDeps {
  /** The drive storage as the signed-in person (S3 in the app, the in-memory drive in the playground). */
  storage: ArchiveOps;
}

export const ARCHIVE_ACTION = "archive";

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
  };
}
