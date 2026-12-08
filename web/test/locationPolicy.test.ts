import { describe, expect, it } from "vitest";
import { READ_ONLY, type Access } from "../src/access";
import {
  actionNeeds,
  canWriteAt,
  canWriteSomewhere,
  driveLocation,
  hiddenHere,
  listDriveLocations,
  locationPolicy,
  personalPrefix,
  shownWhere,
  type Capabilities,
  type LocationKind,
} from "../src/locationPolicy";

/*
 * Checked by hand against the `authenticated` policy in infra/identity.tf
 * (ADR 0010, 0009, 0011, 0022). Statement ids per location:
 * - Global/:             ListDriveFolder, ReadDriveObjects (everyone);
 *                        WriteDriveObjects (incl. GetObjectVersion), ListDriveVersions
 *                        (global_access = write).
 * - Personal/<email>/:   ListOwnPersonalFolder (incl. ListBucketVersions),
 *                        ManageOwnPersonalObjects (incl. GetObjectVersion) (personal = yes),
 *                        only for the caller's own `email` tag.
 * restoreVersions follows the version actions: exactly where write is, never in Deleted/
 * or Archived/ (no GetObjectVersion there; ADR 0020).
 * archive follows move, with archive = yes: writers may PutObject into the matching part
 * of Archived/ (ManageArchivedSharedObjects, ManageOwnArchivedObjects).
 * - Deleted/:            ListDeletedFolder, ManageDeletedObjects (trash = yes). Writers'
 *                        PutObject into Deleted/ (MoveSharedFilesToDeleted,
 *                        MoveOwnPersonalFilesToDeleted) is part of Delete elsewhere, not
 *                        a capability of the Deleted folder itself.
 * - Archived/ (all of it, issue #208): ListArchivedFolder (incl. ListBucketVersions),
 *                        ReadArchivedObjects (archive = yes): read.
 *                        RetrieveArchivedObjectsAsSharedWriter (global_access = write),
 *                        RetrieveArchivedObjectsAsPersonalOwner (personal = yes): retrieve.
 *                        ManageArchivedSharedObjects (Archived/Global/*, global_access = write),
 *                        ManageOwnArchivedObjects (Archived/Personal/<own email>/*, personal = yes)
 *                        plus write on the original place: unarchive.
 * Change IAM there, change this table and src/locationPolicy.ts together.
 */

const ME = "Me@X.com";
const NONE: Access = READ_ONLY;
const WRITE: Access = { ...NONE, globalWrite: true };
const PERSONAL: Access = { ...NONE, personal: true };
const TRASH: Access = { ...NONE, trash: true };
const ARCHIVE: Access = { ...NONE, archive: true };
const WRITE_ARCHIVE: Access = { ...NONE, globalWrite: true, archive: true };
const PERSONAL_ARCHIVE: Access = { ...NONE, personal: true, archive: true };
const ALL: Access = { globalWrite: true, personal: true, trash: true, archive: true };

const NO = { read: false, write: false, move: false, manageDeleted: false, restoreVersions: false, archive: false, retrieve: false, unarchive: false };
const C = {
  nothing: NO,
  read: { ...NO, read: true },
  write: { ...NO, read: true, write: true, move: true, restoreVersions: true },
  full: { ...NO, read: true, write: true, move: true, restoreVersions: true, archive: true },
  deleted: { ...NO, read: true, manageDeleted: true },
  retrieve: { ...NO, read: true, retrieve: true },
  manage: { ...NO, read: true, retrieve: true, unarchive: true },
} satisfies Record<string, Capabilities>;

const RW = ["delete", "get", "list", "write"];
const R = ["get", "list"];

// prettier-ignore
const table: [string, Access, string, LocationKind, Capabilities, string[]][] = [
  // who,          access,           prefix or key,                     kind,       capabilities, Storage Browser permissions
  ["read-only",    NONE,             "Global/",                         "shared",   C.read,     R],
  ["writer",       WRITE,            "Global/photos/a.jpg",             "shared",   C.write,    RW],
  ["writer",       WRITE,            "Global/",                         "shared",   C.write,    RW],
  ["archiver",     WRITE_ARCHIVE,    "Global/",                         "shared",   C.full,     RW],
  ["archive-only", ARCHIVE,          "Global/",                         "shared",   C.read,     R],
  ["personal",     PERSONAL,         "Global/",                         "shared",   C.read,     R],
  ["trash",        TRASH,            "Global/",                         "shared",   C.read,     R],
  ["everyone",     ALL,              "Global/",                         "shared",   C.full,     RW],
  ["read-only",    NONE,             "Personal/me@x.com/",              "personal", C.nothing,  []],
  ["writer",       WRITE,            "Personal/me@x.com/",              "personal", C.nothing,  []],
  ["trash",        TRASH,            "Personal/me@x.com/",              "personal", C.nothing,  []],
  ["personal",     PERSONAL,         "Personal/me@x.com/",              "personal", C.write,    RW],
  ["personal",     PERSONAL,         "Personal/me@x.com/tax/a.pdf",     "personal", C.write,    RW],
  ["personal+arc", PERSONAL_ARCHIVE, "Personal/me@x.com/",              "personal", C.full,     RW],
  ["everyone",     ALL,              "Personal/me@x.com/",              "personal", C.full,     RW],
  ["everyone",     ALL,              "Personal/mom@x.com/",             "other",    C.nothing,  []],
  ["everyone",     ALL,              "Personal/me@x.com.evil/",         "other",    C.nothing,  []],
  ["read-only",    NONE,             "Deleted/",                        "deleted",  C.nothing,  []],
  ["writer",       WRITE,            "Deleted/",                        "deleted",  C.nothing,  []],
  ["personal",     PERSONAL,         "Deleted/",                        "deleted",  C.nothing,  []],
  ["trash",        TRASH,            "Deleted/",                        "deleted",  C.deleted,  R],
  ["everyone",     ALL,              "Deleted/Global/a (deleted).jpg",  "deleted",  C.deleted,  R],
  ["read-only",    NONE,             "Archived/",                       "archived", C.nothing,  []],
  ["writer",       WRITE,            "Archived/Global/",                "archived", C.nothing,  []],
  ["trash",        TRASH,            "Archived/Global/",                "archived", C.nothing,  []],
  ["archive-only", ARCHIVE,          "Archived/",                       "archived", C.read,     R],
  ["archive-only", ARCHIVE,          "Archived/Personal/mom@x.com/a",   "archived", C.read,     R],
  ["archiver",     WRITE_ARCHIVE,    "Archived/",                       "archived", C.manage,   R],
  ["archiver",     WRITE_ARCHIVE,    "Archived/Global/photos/a.jpg",    "archived", C.manage,   R],
  ["archiver",     WRITE_ARCHIVE,    "Archived/Personal/",              "archived", C.retrieve, R],
  ["archiver",     WRITE_ARCHIVE,    "Archived/Personal/me@x.com/",     "archived", C.retrieve, R],
  ["personal+arc", PERSONAL_ARCHIVE, "Archived/",                       "archived", C.manage,   R],
  ["personal+arc", PERSONAL_ARCHIVE, "Archived/Global/",                "archived", C.retrieve, R],
  ["personal+arc", PERSONAL_ARCHIVE, "Archived/Personal/",              "archived", C.manage,   R],
  ["personal+arc", PERSONAL_ARCHIVE, "Archived/Personal/me@x.com/x",    "archived", C.manage,   R],
  ["personal+arc", PERSONAL_ARCHIVE, "Archived/Personal/mom@x.com/x",   "archived", C.retrieve, R],
  ["everyone",     ALL,              "Archived/",                       "archived", C.manage,   R],
  ["everyone",     ALL,              "Archived/Global/",                "archived", C.manage,   R],
  ["everyone",     ALL,              "Archived/Personal/me@x.com/",     "archived", C.manage,   R],
  ["everyone",     ALL,              "Archived/Personal/mom@x.com/",    "archived", C.retrieve, R],
  ["everyone",     ALL,              "Archived/Deleted/",               "archived", C.retrieve, R],
  ["everyone",     ALL,              "",                                "other",    C.nothing,  []],
  ["everyone",     ALL,              "Other/",                          "other",    C.nothing,  []],
];

describe("locationPolicy", () => {
  it.each(table)("%s at %j is %s", (_who, access, prefix, kind, capabilities, permissions) => {
    expect(locationPolicy(access, ME, prefix)).toEqual({ kind, ...capabilities, permissions });
  });

  it("matches the personal folder by lower-cased, trimmed email, and never with no email", () => {
    expect(personalPrefix(" Linh.Hua@Example.com ")).toBe("Personal/linh.hua@example.com/");
    expect(locationPolicy(PERSONAL, "", "Personal//").kind).toBe("other");
    expect(locationPolicy(PERSONAL, "  ", "Personal/").write).toBe(false);
    expect(locationPolicy(PERSONAL_ARCHIVE, "", "Archived/Personal/").unarchive).toBe(false);
    expect(locationPolicy(PERSONAL_ARCHIVE, "", "Archived/").unarchive).toBe(false);
  });
});

describe("shownWhere and hiddenHere", () => {
  const at = (access: Access, prefix: string) => locationPolicy(access, ME, prefix);

  it("marks an action with what it needs, and Storage Browser never hides it", () => {
    const item = { label: "Archive", ...shownWhere("archive") };
    expect(item).toEqual({ label: "Archive", needs: "archive", hide: false });
    expect(actionNeeds({ actionListItem: item })).toBe("archive");
    expect(actionNeeds({ actionListItem: { label: "Copy" } })).toBeUndefined();
    expect(actionNeeds(undefined)).toBeUndefined();
  });

  it("hides each action where the open folder lacks its capability", () => {
    expect(hiddenHere("write", at(NONE, "Global/"))).toBe(true);
    expect(hiddenHere("write", at(WRITE, "Global/"))).toBe(false);
    expect(hiddenHere("move", at(PERSONAL, personalPrefix(ME)))).toBe(false);
    expect(hiddenHere("move", at(TRASH, "Deleted/"))).toBe(true);
    expect(hiddenHere("manageDeleted", at(TRASH, "Deleted/"))).toBe(false);
    expect(hiddenHere("manageDeleted", at(ALL, "Global/"))).toBe(true);
    expect(hiddenHere(undefined, undefined)).toBe(false);
    expect(hiddenHere("read", undefined)).toBe(true);
  });

  it("tells the Archived folder from the others, which permission strings can't", () => {
    // Read-only Global/ and a manager's Archived/Global/ have the same permissions, not the same actions.
    expect(at(NONE, "Global/").permissions).toEqual(at(ALL, "Archived/Global/").permissions);
    expect(hiddenHere("retrieve", at(NONE, "Global/"))).toBe(true);
    expect(hiddenHere("retrieve", at(ALL, "Archived/Global/"))).toBe(false);
    expect(hiddenHere("retrieve", at(ARCHIVE, "Archived/Global/"))).toBe(true);
    expect(hiddenHere("unarchive", at(ALL, "Archived/"))).toBe(false);
    // Someone else's personal file: anyone who writes may retrieve it, only its owner unarchives it.
    expect(hiddenHere("retrieve", at(ALL, "Archived/Personal/mom@x.com/"))).toBe(false);
    expect(hiddenHere("unarchive", at(ALL, "Archived/Personal/mom@x.com/"))).toBe(true);
    expect(hiddenHere("archive", at(ALL, "Archived/Global/"))).toBe(true);
    expect(hiddenHere("archive", at(WRITE, "Global/"))).toBe(true);
    expect(hiddenHere("archive", at(WRITE_ARCHIVE, "Global/"))).toBe(false);
    expect(hiddenHere("manageDeleted", at(ALL, "Archived/Global/"))).toBe(true);
  });

  it("shows restoreVersions only where the person can write, never in Deleted/ or Archived/", () => {
    expect(hiddenHere("restoreVersions", at(NONE, "Global/"))).toBe(true);
    expect(hiddenHere("restoreVersions", at(WRITE, "Global/"))).toBe(false);
    expect(hiddenHere("restoreVersions", at(PERSONAL, personalPrefix(ME)))).toBe(false);
    expect(hiddenHere("restoreVersions", at(WRITE, personalPrefix(ME)))).toBe(true);
    expect(hiddenHere("restoreVersions", at(ALL, "Personal/mom@x.com/"))).toBe(true);
    expect(hiddenHere("restoreVersions", at(ALL, "Deleted/"))).toBe(true);
    expect(hiddenHere("restoreVersions", at(ALL, "Archived/Global/"))).toBe(true);
  });
});

describe("canWriteAt (Restore's check)", () => {
  it("allows Global/ with write access and only the person's own folder", () => {
    const can = canWriteAt(ALL, ME);
    expect(can("Global/a.jpg")).toBe(true);
    expect(can("Personal/me@x.com/a.jpg")).toBe(true);
    expect(can("Personal/mom@x.com/a.jpg")).toBe(false);
    expect(can("Deleted/Global/a.jpg")).toBe(false);
    expect(can("Archived/Global/a.jpg")).toBe(false);
    const readOnly = canWriteAt(TRASH, ME);
    expect(readOnly("Global/a.jpg")).toBe(false);
    expect(readOnly("Personal/me@x.com/a.jpg")).toBe(false);
  });
});

describe("Storage Browser locations", () => {
  it("opens at the shared drive, read-only without write access", () => {
    expect(driveLocation("family-drive-files-123", WRITE)).toEqual({
      bucket: "family-drive-files-123",
      prefix: "Global/",
      type: "PREFIX",
      permissions: ["delete", "get", "list", "write"],
    });
    expect(driveLocation("b", NONE).permissions).toEqual(["get", "list"]);
  });

  const home = async (email: string, access: Access) => (await listDriveLocations("b", email, access)()).items;

  it("lists every readable location on Home: Global, Personal, Archived, Deleted", async () => {
    const { items, nextToken } = await listDriveLocations("b", ME, ALL)();
    expect(items.map((i) => [i.id, i.prefix, i.permissions])).toEqual([
      ["Global", "Global/", ["delete", "get", "list", "write"]],
      ["Personal", "Personal/me@x.com/", ["delete", "get", "list", "write"]],
      ["Archived", "Archived/", ["get", "list"]],
      ["Deleted", "Deleted/", ["get", "list"]],
    ]);
    expect(items[0]).toMatchObject({ bucket: "b", type: "PREFIX" });
    expect(nextToken).toBeUndefined();
  });

  it("leaves out what the person can't open", async () => {
    expect((await home(ME, NONE)).map((i) => i.prefix)).toEqual(["Global/"]);
    expect((await home(ME, WRITE)).map((i) => i.prefix)).toEqual(["Global/"]);
    expect((await home(ME, ARCHIVE)).map((i) => i.prefix)).toEqual(["Global/", "Archived/"]);
    expect((await home("  ", ALL)).map((i) => i.prefix)).toEqual(["Global/", "Archived/", "Deleted/"]);
    expect((await home(ME, PERSONAL)).map((i) => [i.prefix, i.permissions])).toEqual([
      ["Global/", ["get", "list"]],
      ["Personal/me@x.com/", ["delete", "get", "list", "write"]],
    ]);
  });

  it("says whether \"+ New\" belongs on the drive screen", () => {
    expect(canWriteSomewhere(ME, NONE)).toBe(false);
    expect(canWriteSomewhere(ME, TRASH)).toBe(false);
    expect(canWriteSomewhere(ME, WRITE)).toBe(true);
    expect(canWriteSomewhere(ME, PERSONAL)).toBe(true);
    expect(canWriteSomewhere("", PERSONAL)).toBe(false);
  });
});
