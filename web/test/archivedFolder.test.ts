import { describe, expect, it, vi } from "vitest";
import { archivedTopLevel, withArchivedTopLevel } from "../src/archive/folderFeature";
import type { ListHandler } from "../src/driveHost/feature";
import type { FolderListing } from "../src/storage/driveStorage";

const ME = "me@x.com";
const ALL = { globalWrite: true, personal: true, trash: true };
const NONE = { globalWrite: false, personal: false, trash: false };

describe("the Archived folder's top level (#127)", () => {
  it("is listed without S3: the shared part, and the person's own part", async () => {
    const inner: ListHandler = vi.fn(async () => ({ items: [{ key: "x" }] }));
    const list = archivedTopLevel(ME, ALL)(inner);
    expect(await list({ config: {}, prefix: "Archived/" })).toEqual({
      items: [
        { key: "Archived/Global/", id: "Archived/Global/", type: "FOLDER" },
        { key: "Archived/Personal/me@x.com/", id: "Archived/Personal/me@x.com/", type: "FOLDER" },
      ],
    });
    expect(inner).not.toHaveBeenCalled();
    expect((await archivedTopLevel(ME, NONE)(inner)({ config: {}, prefix: "Archived/" })).items).toHaveLength(1);
    expect(await list({ config: {}, prefix: "Archived/", options: { exclude: "FOLDER" } })).toEqual({ items: [] });
  });

  it("passes every other folder through, inside Archived/ too", async () => {
    const inner: ListHandler = vi.fn(async () => ({ items: [{ key: "x" }] }));
    const list = archivedTopLevel(ME, ALL)(inner);
    await list({ config: {}, prefix: "Archived/Global/" });
    await list({ config: {}, prefix: "Global/" });
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it("answers the pager's count the same way", async () => {
    const listFolder = vi.fn(async (_prefix: string): Promise<FolderListing> => ({ files: [], folders: ["Global/a/"] }));
    const storage = withArchivedTopLevel({ listFolder }, ME, ALL);
    expect(await storage.listFolder("Archived/")).toEqual({ files: [], folders: ["Archived/Global/", "Archived/Personal/me@x.com/"] });
    expect(await storage.listFolder("Global/")).toEqual({ files: [], folders: ["Global/a/"] });
    expect(listFolder).toHaveBeenCalledTimes(1);
  });
});
