import { describe, expect, it, vi } from "vitest";
import { archiveFeature, ARCHIVED_NOTE, withArchiveStatus } from "../src/archive/feature";
import { archiveState, createArchiveStatusStore, isAvailable, statusOf } from "../src/archive/status";
import type { ListHandler, NoteHost } from "../src/driveHost/feature";
import { locationPolicy } from "../src/locationPolicy";
import { memoryDriveStorage } from "../src/storage/memoryStorage";

const UNTIL = new Date("2026-12-13T07:58:00Z");

describe("archiveState (#130)", () => {
  it("reads storage class and retrieval: Archived, Retrieving…, Available until", () => {
    expect(archiveState({ storageClass: "STANDARD" })).toBeNull();
    expect(archiveState({})).toBeNull();
    expect(archiveState({ storageClass: "DEEP_ARCHIVE" })).toEqual({ kind: "archived" });
    expect(archiveState({ storageClass: "DEEP_ARCHIVE", retrieval: { state: "in-progress" } })).toEqual({ kind: "retrieving" });
    expect(archiveState({ storageClass: "DEEP_ARCHIVE", retrieval: { state: "ready", until: UNTIL } })).toEqual({ kind: "available", until: UNTIL });
  });

  it("blocks opening and downloading until a file is available", () => {
    expect(statusOf({ kind: "archived" })).toEqual({ text: "Archived", blocked: "Retrieve it first (up to 48 hours)." });
    expect(statusOf({ kind: "retrieving" })?.text).toBe("Retrieving…");
    expect(statusOf({ kind: "retrieving" })?.blocked).toBeTruthy();
    expect(statusOf({ kind: "available", until: UNTIL })?.text).toMatch(/^Available until /);
    expect(statusOf({ kind: "available", until: UNTIL })?.blocked).toBeUndefined();
    expect(statusOf(null)).toBeNull();
    expect([isAvailable(undefined), isAvailable(null), isAvailable({ kind: "available", until: UNTIL })]).toEqual([true, true, true]);
    expect([isAvailable({ kind: "archived" }), isAvailable({ kind: "retrieving" })]).toEqual([false, false]);
  });
});

describe("the Archived folder's listing", () => {
  const seed = [
    { key: "Archived/Global/a.mp4", body: "a", storageClass: "DEEP_ARCHIVE" },
    { key: "Global/b.txt", body: "b" },
  ];

  it("records each file's state from the drive storage, only inside Archived/", async () => {
    const memory = memoryDriveStorage(seed);
    const listFolder = vi.spyOn(memory, "listFolder");
    const store = createArchiveStatusStore();
    const inner: ListHandler = vi.fn(async () => ({ items: [{ key: "x" }] }));
    const list = withArchiveStatus(memory, store)(inner);

    expect(await list({ config: {}, prefix: "Archived/Global/" })).toEqual({ items: [{ key: "x" }] });
    expect(store.get("Archived/Global/a.mp4")).toEqual({ kind: "archived" });
    await list({ config: {}, prefix: "Global/" });
    await list({ config: {}, prefix: "Archived/" });
    expect(listFolder).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledTimes(3);
  });

  it("still lists the folder when the status listing fails", async () => {
    const store = createArchiveStatusStore();
    const failing = { listFolder: async () => Promise.reject(new Error("denied")) };
    const list = withArchiveStatus(failing, store)(async () => ({ items: [{ key: "x" }] }));
    expect(await list({ config: {}, prefix: "Archived/Global/" })).toEqual({ items: [{ key: "x" }] });
    expect(store.get("Archived/Global/a.mp4")).toBeUndefined();
  });
});

describe("archiveFeature in Archived/", () => {
  const access = { globalWrite: true, personal: true, trash: true, archive: true };
  const memory = memoryDriveStorage([
    { key: "Archived/Global/a.mp4", body: "a", storageClass: "DEEP_ARCHIVE" },
    { key: "Archived/Global/b.md", body: "b", storageClass: "DEEP_ARCHIVE", retrieval: { readyAt: new Date(0), expiresAt: new Date(Date.now() + 86_400_000) } },
  ]);
  const feature = archiveFeature({ storage: memory, canWriteTo: () => true });
  const listed = () => feature.wrapList!(async () => ({ items: [] }))({ config: {}, prefix: "Archived/Global/" });

  it("gives files a status, and none outside Archived/", async () => {
    await listed();
    expect(feature.fileStatus!("Archived/Global/a.mp4")).toEqual({ text: "Archived", blocked: "Retrieve it first (up to 48 hours)." });
    expect(feature.fileStatus!("Archived/Global/b.md")?.blocked).toBeUndefined();
    expect(feature.fileStatus!("Global/a.mp4")).toBeNull();
  });

  it("disables Download while a selected file isn't retrieved, and for folders in Archived/", async () => {
    await listed();
    const disable = (feature.defaultActions!.download as { actionListItem: { disable(s?: unknown[]): boolean } }).actionListItem.disable;
    expect(disable([{ key: "Archived/Global/b.md", type: "FILE" }])).toBe(false);
    expect(disable([{ key: "Archived/Global/b.md", type: "FILE" }, { key: "Archived/Global/a.mp4", type: "FILE" }])).toBe(true);
    expect(disable([{ key: "Archived/Global/trip/", type: "FOLDER" }])).toBe(true);
    expect(disable([{ key: "Global/trip/", type: "FOLDER" }])).toBe(false);
    expect(disable([])).toBe(true);
  });

  it("notes the retrieval time above the Archived folder's list only", () => {
    const at = (prefix: string): NoteHost => ({
      email: "a@x.com",
      access,
      location: { prefix, path: "" },
      policy: locationPolicy(access, "a@x.com", prefix),
    });
    expect(feature.note!(at("Archived/"))).toBe(ARCHIVED_NOTE);
    expect(feature.note!(at("Global/"))).toBeNull();
  });
});
