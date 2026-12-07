/**
 * Location policy (issue #38): who can do what where, in one place.
 *
 * The browser mirrors IAM's rule (infra/identity.tf, the `authenticated`
 * policy) only to hide what IAM would refuse. Display only: the session tags
 * stay the security boundary (ADR 0010). Every web caller that asks "can this
 * person write / move / manage Deleted here?" reads it from this module.
 *
 * Location kinds (GLOSSARY.md):
 * - `shared`: the shared drive, `Global/`. Everyone reads; `globalWrite` writes.
 * - `personal`: the signed-in person's own folder, `Personal/<email>/`, keyed
 *   by lower-cased email (ADR 0009); only with the `personal` flag.
 * - `deleted`: the Deleted folder, `Deleted/` (ADR 0011); only with `trash`.
 * - `archived`: the Archived folder, `Archived/` (ADR 0022). `Archived/Global/`
 *   for everyone who reads Global/, `Archived/Personal/<email>/` for its owner
 *   with `personal`; Retrieve and Unarchive where the original place is writable.
 * - `other`: anything else, including someone else's personal folder: nothing.
 *
 * Storage Browser's own actions (Upload, Create folder, Copy, Download) follow
 * a location's `permissions`. Ours name the capability they need
 * (`shownWhere`), and the drive's ⋮ menu checks it against the open folder's
 * policy (`hiddenHere`): four permission strings can't tell five kinds apart (#127).
 */
import type { Access } from "./access";

/** The shared drive: everyone signed in can read it; writing depends on their access level. */
export const DRIVE_PREFIX = "Global/";
/** Personal folders live at `Personal/<email>/`; IAM allows only the caller's own (ADR 0009). */
export const PERSONAL_PREFIX = "Personal/";
/** The Deleted folder (issue #24, ADR 0011). Delete in the app moves files here, under their original path. */
export const DELETED_PREFIX = "Deleted/";
/** The Archived folder (ADR 0022). Archive moves files here, under their original path, into S3 Glacier Deep Archive. */
export const ARCHIVED_PREFIX = "Archived/";

export type LocationKind = "shared" | "personal" | "deleted" | "archived" | "other";

/** What the signed-in person can do in a location. */
export interface Capabilities {
  /** List and download. */
  read: boolean;
  /** Upload, create folders, copy into, import from Google Drive, edit text files. */
  write: boolean;
  /** Move files away and Delete (which moves them to Deleted/): needs write and delete. */
  move: boolean;
  /** Restore, Delete permanently and Empty Deleted: only in the Deleted folder. */
  manageDeleted: boolean;
  /** List a file's earlier versions and restore one (ADR 0020): exactly where `write` is, never in Deleted/. */
  restoreVersions: boolean;
  /** Archive files into the Archived folder (ADR 0022): exactly where `move` is. */
  archive: boolean;
  /** Retrieve and Unarchive: in the Archived folder, where the person could write the original place. */
  manageArchived: boolean;
}

export type Capability = keyof Capabilities;

type Permission = "delete" | "get" | "list" | "write";

export interface LocationPolicy extends Capabilities {
  kind: LocationKind;
  /** Storage Browser permissions, which its own actions read. */
  permissions: Permission[];
}

/**
 * The signed-in person's folder prefix. Lower-cased because IAM compares it,
 * case-sensitively, with the raw `email` claim, and Google sends emails in
 * lower case. An email with capitals in its claim would get AccessDenied.
 */
export function personalPrefix(email: string): string {
  return `${PERSONAL_PREFIX}${email.trim().toLowerCase()}/`;
}

/** Which kind of location a prefix or key is in, for this person. */
export function locationKind(prefixOrKey: string, email: string): LocationKind {
  if (prefixOrKey.startsWith(DRIVE_PREFIX)) return "shared";
  if (prefixOrKey.startsWith(DELETED_PREFIX)) return "deleted";
  if (prefixOrKey.startsWith(ARCHIVED_PREFIX)) return archivedKind(prefixOrKey.slice(ARCHIVED_PREFIX.length), email);
  if (email.trim() && prefixOrKey.startsWith(personalPrefix(email))) return "personal";
  return "other";
}

/**
 * Inside `Archived/`: its top folder and the shared part are "archived", and so
 * is the person's own personal part; anyone else's is "other".
 */
function archivedKind(rest: string, email: string): LocationKind {
  if (!rest.startsWith(PERSONAL_PREFIX)) return "archived";
  return email.trim() && rest.startsWith(personalPrefix(email)) ? "archived" : "other";
}

const NOTHING: Capabilities = {
  read: false,
  write: false,
  move: false,
  manageDeleted: false,
  restoreVersions: false,
  archive: false,
  manageArchived: false,
};

/** In the Archived folder: read where the original place is readable, manage where it's writable. */
function archivedCapabilities(prefixOrKey: string, access: Access, email: string): Capabilities {
  const original = prefixOrKey.slice(ARCHIVED_PREFIX.length);
  // The top folder lists the parts the person may open (archivedFolders); it holds no files.
  if (original === "") return { ...NOTHING, read: true };
  // Only files from the shared drive and personal folders are ever archived.
  const kind = locationKind(original, email);
  if (kind !== "shared" && kind !== "personal") return NOTHING;
  const there = capabilitiesFor(kind, access, original, email);
  return there.read ? { ...NOTHING, read: true, manageArchived: there.write } : NOTHING;
}

function capabilitiesFor(kind: LocationKind, access: Access, prefixOrKey: string, email: string): Capabilities {
  switch (kind) {
    case "shared": // ListDriveFolder, ReadDriveObjects; WriteDriveObjects, ListDriveVersions with global_access = write
      return {
        ...NOTHING,
        read: true,
        write: access.globalWrite,
        move: access.globalWrite,
        restoreVersions: access.globalWrite,
        archive: access.globalWrite,
      };
    case "personal": // ListOwnPersonalFolder, ManageOwnPersonalObjects (with their version actions) with personal = yes
      return access.personal ? { ...NOTHING, read: true, write: true, move: true, restoreVersions: true, archive: true } : NOTHING;
    case "deleted": // ListDeletedFolder, ManageDeletedObjects with trash = yes; no PutObject to list or read back
      return access.trash ? { ...NOTHING, read: true, manageDeleted: true } : NOTHING;
    case "archived": // ListArchived*, ReadArchived*, ManageArchived* (archivedCapabilities)
      return archivedCapabilities(prefixOrKey, access, email);
    case "other":
      return NOTHING;
  }
}

/**
 * Storage Browser's own actions follow these: Upload, Create folder and Copy
 * need "write", Download needs "get". "delete" goes with `move`; the built-in
 * Delete's config is ours (trash/actions.ts), so nothing reads it back.
 */
function toPermissions(c: Capabilities): Permission[] {
  const p: Permission[] = [];
  if (c.move) p.push("delete");
  if (c.read) p.push("get", "list");
  if (c.write) p.push("write");
  return p;
}

/** What the person can do at a location prefix, a folder inside one, or a single key. */
export function locationPolicy(access: Access, email: string, prefixOrKey: string): LocationPolicy {
  const kind = locationKind(prefixOrKey, email);
  const capabilities = capabilitiesFor(kind, access, prefixOrKey, email);
  return { kind, ...capabilities, permissions: toPermissions(capabilities) };
}

/**
 * An action's `actionListItem` fields: Storage Browser never hides it (its
 * `hide` only sees permission strings), and the drive's ⋮ menu shows it only
 * where the open folder's policy has `capability` (`hiddenHere`).
 */
export function shownWhere(capability: Capability): { needs: Capability; hide: false } {
  return { needs: capability, hide: false };
}

/** The capability an action config asked for with `shownWhere`, if any. */
export function actionNeeds(config: unknown): Capability | undefined {
  const item = (config as { actionListItem?: { needs?: Capability } } | null | undefined)?.actionListItem;
  return item?.needs;
}

/** Whether an action that needs `capability` is hidden where `policy` applies (no policy: hidden). */
export function hiddenHere(capability: Capability | undefined, policy: Capabilities | undefined): boolean {
  if (!capability) return false;
  return !policy?.[capability];
}

/** Whether Restore (or anything else) may write the file at `key` for this person. */
export function canWriteAt(access: Access, email: string) {
  return (key: string) => locationPolicy(access, email, key).write;
}

function storageLocation(bucket: string, prefix: string, policy: LocationPolicy) {
  return { bucket, prefix, type: "PREFIX" as const, permissions: [...policy.permissions] };
}

/** Storage Browser location for the shared drive, so it opens there instead of a location picker. */
export function driveLocation(bucket: string, access: Access) {
  return storageLocation(bucket, DRIVE_PREFIX, locationPolicy(access, "", DRIVE_PREFIX));
}

/** The locations on Home, in order: the shared drive, the person's own folder, Archived, Deleted. */
function homeLocations(email: string, access: Access) {
  const candidates = [
    { id: "Global", prefix: DRIVE_PREFIX },
    ...(email.trim() ? [{ id: "Personal", prefix: personalPrefix(email) }] : []),
    { id: "Archived", prefix: ARCHIVED_PREFIX },
    { id: "Deleted", prefix: DELETED_PREFIX },
  ];
  return candidates
    .map((c) => ({ ...c, policy: locationPolicy(access, email, c.prefix) }))
    .filter((c) => c.policy.read);
}

/**
 * What Home lists: every location the person can read. Nobody else's folder:
 * listing them would need the allowlist in the browser, and IAM denies opening
 * them anyway. Replaces the Amplify adapter's listLocations, which can only
 * derive paths from the identity ID.
 */
export function listDriveLocations(bucket: string, email: string, access: Access) {
  const items = driveLocations(bucket, email, access);
  return async () => ({ items, nextToken: undefined });
}

/**
 * The locations the person can read, in Home's order, as Storage Browser
 * locations: what Home lists and the sidebar links to (issue #13). `id` is
 * "Global", "Personal", "Archived" or "Deleted".
 */
export function driveLocations(bucket: string, email: string, access: Access) {
  return homeLocations(email, access).map(({ id, prefix, policy }) => ({ id, ...storageLocation(bucket, prefix, policy) }));
}

/** Whether the person can write in any location ("+ New" is shown, disabled where they can't write). */
export function canWriteSomewhere(email: string, access: Access): boolean {
  return homeLocations(email, access).some((l) => l.policy.write);
}

/**
 * The folders the Archived folder's top level shows: the shared part, and the
 * person's own part when they have a personal folder. Listed without S3: IAM
 * lets nobody list `Archived/` itself, which would show everyone's emails.
 */
export function archivedFolders(email: string, access: Access): string[] {
  const parts = [`${ARCHIVED_PREFIX}${DRIVE_PREFIX}`, ...(email.trim() ? [`${ARCHIVED_PREFIX}${personalPrefix(email)}`] : [])];
  return parts.filter((p) => locationPolicy(access, email, p).read);
}
