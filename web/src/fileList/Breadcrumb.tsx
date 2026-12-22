import { useCallback, useContext, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { componentsDefault } from "@aws-amplify/ui-react-storage/browser";
import { DriveHostContext } from "../driveHost/hostContext";
import { LOCATION_LABELS } from "../driveHost/locationLabels";
import { Icon } from "../theme/Icon";
import { useDismiss } from "../theme/useDismiss";
import { usePhone } from "../theme/usePhone";

/** Storage Browser's Navigation props (@aws-amplify/ui-react-storage 3.18.4). */
export interface NavigationProps {
  items: { isCurrent?: boolean; name?: string; onNavigate?: () => void }[];
}
type Crumb = NavigationProps["items"][number];

/**
 * Storage Browser's `Navigation` slot as Drive's breadcrumb (issue #13): the
 * location's name ("Shared drive", "My files", "Deleted") then its folders,
 * large, with chevrons. Storage Browser starts it with Home and then
 * "<bucket>/<prefix>"; the sidebar replaces Home, so it's dropped, and the
 * location's own name replaces the bucket path.
 *
 * On a phone it stays on one line (issue #219): when the whole path doesn't
 * fit, it shows "… > <current folder>", and "…" lists the parent folders.
 */
export function Breadcrumb({ items }: NavigationProps) {
  const host = useContext(DriveHostContext);
  const phone = usePhone();
  const kind = host?.location ? host.policy.kind : "other";
  const fromHome = items.length > 1 && items[0].name === "Home";
  const shown = (fromHome ? items.slice(1) : items).map((item, i) =>
    i === 0 && fromHome && kind !== "other" ? { ...item, name: LOCATION_LABELS[kind].label } : item,
  );
  const { containerRef, measureRef, fits } = useFits(phone && shown.length > 1);
  if (!shown.length) return null;
  const collapsed = phone && shown.length > 1 && !fits;
  return (
    <nav aria-label="Breadcrumb" className={phone ? "breadcrumb breadcrumb--one-line" : "breadcrumb"} ref={containerRef}>
      {collapsed ? (
        <ol className="breadcrumb__list">
          <li className="breadcrumb__item">
            <ParentsMenu parents={shown.slice(0, -1)} locationIcon={kind !== "other" && fromHome ? LOCATION_LABELS[kind].icon : "folder"} />
          </li>
          <CrumbItem item={shown[shown.length - 1]} separator />
        </ol>
      ) : (
        <CrumbList items={shown} />
      )}
      {/* The whole path, out of sight, to tell whether it fits on the line. */}
      {phone && shown.length > 1 && (
        <div className="breadcrumb__measure" aria-hidden="true" ref={measureRef}>
          <CrumbList items={shown} inert />
        </div>
      )}
    </nav>
  );
}

function CrumbList({ items, inert }: { items: Crumb[]; inert?: boolean }) {
  return (
    <ol className="breadcrumb__list">
      {items.map((item, i) => (
        <CrumbItem key={i} item={item} separator={i > 0} inert={inert} />
      ))}
    </ol>
  );
}

function CrumbItem({ item, separator, inert }: { item: Crumb; separator: boolean; inert?: boolean }) {
  return (
    <li className={item.isCurrent ? "breadcrumb__item breadcrumb__item--current" : "breadcrumb__item"}>
      {separator && <Icon name="chevron_right" className="breadcrumb__separator" />}
      {item.isCurrent ? (
        <span className="breadcrumb__current" aria-current={inert ? undefined : "page"} title={item.name}>
          {item.name}
        </span>
      ) : (
        <button type="button" className="breadcrumb__link" tabIndex={inert ? -1 : undefined} onClick={inert ? undefined : item.onNavigate}>
          {item.name}
        </button>
      )}
    </li>
  );
}

/**
 * Whether the hidden copy of the whole path fits in the breadcrumb's width,
 * kept up to date as either changes size. Fits by default (and where
 * ResizeObserver is missing), so nothing collapses until it's measured.
 */
function useFits(enabled: boolean) {
  const containerRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const box = containerRef.current;
    const full = measureRef.current;
    if (!enabled || !box || !full || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setFits(full.scrollWidth <= box.clientWidth));
    observer.observe(box);
    observer.observe(full);
    return () => observer.disconnect();
  }, [enabled]);
  return { containerRef, measureRef, fits };
}

/** The "…" button and its menu of the folders above the current one, the location first. */
function ParentsMenu({ parents, locationIcon }: { parents: Crumb[]; locationIcon: string }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, useCallback(() => setOpen(false), []), root);
  const toggle = (button: HTMLElement) => {
    if (!open) {
      const r = button.getBoundingClientRect();
      setPlace({ position: "fixed", left: Math.max(8, r.left), top: r.bottom + 4 });
    }
    setOpen((o) => !o);
  };
  return (
    <div className="breadcrumb__parents" ref={root}>
      <button
        type="button"
        className="breadcrumb__link breadcrumb__more"
        aria-label="Parent folders"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => toggle(e.currentTarget)}
      >
        …
      </button>
      {open && (
        <div className="menu breadcrumb__menu" role="menu" aria-label="Parent folders" style={place}>
          {parents.map((item, i) => (
            <button key={i} type="button" role="menuitem" className="menu__item" onClick={() => (setOpen(false), item.onNavigate?.())}>
              <Icon name={i === 0 ? locationIcon : "folder"} />
              {item.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Storage Browser's `Title` slot: the breadcrumb already names the open folder, so its list has no title. */
export function Title(props: { title?: string }) {
  const host = useContext(DriveHostContext);
  if (host?.location && !host.actionType) return null;
  const Default = componentsDefault.Title;
  return Default ? <Default {...props} /> : null;
}
