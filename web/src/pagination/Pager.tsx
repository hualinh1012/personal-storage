import { useContext, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { DriveHostContext } from "../driveHost/hostContext";
import type { FolderState, FolderTracker } from "./folderTracker";
import { usePhone } from "../theme/usePhone";
import { compactPageLinks, jumpStep, pageCount, pageLinks } from "./rows";

/** Storage Browser's Pagination props (@aws-amplify/ui-react-storage 3.18.4). */
export interface PagerProps {
  page?: number;
  hasNextPage?: boolean;
  highestPageVisited?: number;
  onPaginate?: (page: number) => void;
}

/** The folder total, when it's known and applies to the list on screen. */
function totalFor(state: FolderState, listPrefix: string | null): number | undefined {
  if (listPrefix === null || state.prefix !== listPrefix || state.mode !== "browse") return undefined;
  return state.count.status === "done" ? state.count.total : undefined;
}

/**
 * Replaces Storage Browser's pager (`components.Pagination`). In a folder's
 * file list it shows "Page X of N · M items" and every page number once we've
 * counted the folder. While counting, if the count failed, during a search
 * and in other views it falls back to the pages visited so far plus Next.
 */
export function makePager(tracker: FolderTracker) {
  return function Pager(props: PagerProps) {
    // The folder whose file list is open (full prefix); null on Home and in an action's view.
    const host = useContext(DriveHostContext);
    const listPrefix = host?.location && !host.actionType ? host.location.prefix + host.location.path : null;
    return <PagerView {...props} tracker={tracker} listPrefix={listPrefix} />;
  };
}

function PagerView({
  page,
  hasNextPage,
  highestPageVisited,
  onPaginate,
  tracker,
  listPrefix,
}: PagerProps & { tracker: FolderTracker; listPrefix: string | null }) {
  const state = useSyncExternalStore(tracker.subscribe, tracker.getState);
  const phone = usePhone();
  // The tracker describes the list only in the open folder's file list; other
  // views (Home, Copy's destination picker) page through their own items.
  const tracked = listPrefix !== null && state.prefix === listPrefix;
  const total = totalFor(state, listPrefix);
  // A jump to a later page, with the listing it started on: re-listing the
  // folder or a page failing to load (a new listing) drops it.
  const listing = `${state.prefix}|${state.mode}|${state.failures}`;
  const [jump, setJump] = useState<{ target: number; listing: string }>();

  // Storage Browser fetches one page per paginate call, so keep asking for the
  // target until it has the rows to show it. Done once it does.
  const { loadedRows, hasMore, fetching } = state;
  const step = jump && jump.listing === listing && page !== undefined ? jumpStep({ target: jump.target, page, loadedRows, hasMore, fetching }) : "done";
  const target = step === "done" ? undefined : jump?.target;
  // A finished (or dropped) jump is forgotten at once, adjusted while rendering:
  // kept, it would jump again when Refresh or a re-list goes back to page 1.
  if (jump && step === "done") setJump(undefined);
  // onPaginate is a new function on every render of the list; as an Effect
  // Event it isn't a dependency, so each step follows a change in what's loaded.
  const paginate = useEffectEvent((p: number) => onPaginate?.(p));
  useEffect(() => {
    if (step === "paginate" && target !== undefined) paginate(target);
  }, [step, target, page, loadedRows]);

  if (!page) return null;
  const known = total !== undefined;
  const lastPage = known ? Math.max(pageCount(total), page) : Math.max(highestPageVisited ?? page, page);
  // On a phone, fewer numbers (and no summary, see styles.css) so refresh and ⋮ fit beside the pager.
  const links = known || phone ? (phone ? compactPageLinks : pageLinks)(page, lastPage) : Array.from({ length: lastPage }, (_, i) => i + 1);
  const busy = tracked && (fetching || target !== undefined);
  const hasNext = known ? page < lastPage : page < lastPage || !!hasNextPage;

  const go = (p: number) => {
    if (p === page || busy) return;
    if (p > page && tracked) setJump({ target: p, listing });
    else {
      setJump(undefined);
      onPaginate?.(p);
    }
  };

  return (
    <nav aria-label="Pagination" className="pager" aria-busy={busy}>
      <button type="button" className="pager-button" aria-label="Go to previous page" disabled={page <= 1 || busy} onClick={() => go(page - 1)}>
        ‹
      </button>
      {links.map((p, i) =>
        p === "gap" ? (
          <span key={`gap-${i}`} className="pager-gap" aria-hidden="true">
            …
          </span>
        ) : (
          <button
            key={p}
            type="button"
            className={p === page ? "pager-button pager-current" : "pager-button"}
            aria-label={`Page ${p}`}
            aria-current={p === page ? "page" : undefined}
            disabled={busy && p !== page}
            onClick={() => go(p)}
          >
            {p === target ? <span className="pager-loading">{p}</span> : p}
          </button>
        ),
      )}
      <button type="button" className="pager-button" aria-label="Go to next page" disabled={!hasNext || busy} onClick={() => go(page + 1)}>
        ›
      </button>
      {known && (
        <span className="pager-summary">
          Page {page} of {lastPage} · {total.toLocaleString()} {total === 1 ? "item" : "items"}
        </span>
      )}
    </nav>
  );
}
