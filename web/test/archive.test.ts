import { describe, expect, it } from "vitest";
import { archive, archivedKey, retrieve, unarchive, unarchivedKey, type ArchiveOps } from "../src/archive/archive";
import { ARCHIVE_COPY, fromPersonalFolder, mayChargeEarlyDeletion, RETRIEVE_COPY, UNARCHIVE_COPY } from "../src/archive/ArchiveViews";
import { canWriteAt } from "../src/locationPolicy";
import { noteLines } from "../src/trash/TrashViews";
import { memoryDriveStorage, type MemoryDriveStorage } from "../src/storage/memoryStorage";

/** The in-memory drive, recording calls and failing the operations `fail` picks. */
function fakeOps(memory: MemoryDriveStorage, fail: Partial<Record<keyof ArchiveOps, (arg: unknown) => boolean>> = {}) {
  const calls: string[] = [];
  const guarded =
    <A extends unknown[], R>(op: keyof ArchiveOps, fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const arg = args.length === 1 ? args[0] : args;
      calls.push(`${op} ${JSON.stringify(arg)}`);
      if (fail[op]?.(arg)) throw new Error(`${op} denied`);
      return fn(...args);
    };
  const ops = {
    exists: guarded("exists", memory.exists),
    copy: guarded("copy", memory.copy),
    remove: guarded("remove", memory.remove),
    listKeys: guarded("listKeys", memory.listKeys),
    archiveStatus: guarded("archiveStatus", memory.archiveStatus),
    retrieve: guarded("retrieve", memory.retrieve),
  } satisfies ArchiveOps;
  return { ops, calls };
}

const drive = (keys: string[]) => memoryDriveStorage(keys.map((key) => ({ key, body: key })));
const classOf = async (memory: MemoryDriveStorage, key: string) => (await memory.archiveStatus(key)).storageClass;

describe("archivedKey / unarchivedKey", () => {
  it("keeps the whole original path under Archived/, and back", () => {
    expect(archivedKey("Global/photos/a.jpg")).toBe("Archived/Global/photos/a.jpg");
    expect(archivedKey("Personal/a@x.com/tax.pdf")).toBe("Archived/Personal/a@x.com/tax.pdf");
    expect(unarchivedKey("Archived/Global/photos/a.jpg")).toBe("Global/photos/a.jpg");
    expect(unarchivedKey("Archived/Global/photos/")).toBeNull();
    expect(unarchivedKey("Global/photos/a.jpg")).toBeNull();
    expect(unarchivedKey("Archived/")).toBeNull();
  });
});

describe("archive (#129)", () => {
  it("copies a file into Deep Archive before removing the original", async () => {
    const memory = drive(["Global/a.jpg"]);
    const { ops, calls } = fakeOps(memory);
    expect(await archive("Global/a.jpg", ops)).toEqual({ status: "COMPLETE" });
    expect(calls).toEqual([
      'exists "Archived/Global/a.jpg"',
      'copy ["Global/a.jpg","Archived/Global/a.jpg",{"storageClass":"DEEP_ARCHIVE"}]',
      'remove "Global/a.jpg"',
    ]);
    expect(await memory.exists("Global/a.jpg")).toBe(false);
    expect(await classOf(memory, "Archived/Global/a.jpg")).toBe("DEEP_ARCHIVE");
  });

  it("refuses when a file with the same name is already archived, and never overwrites it", async () => {
    const memory = drive(["Global/a.jpg", "Archived/Global/a.jpg"]);
    const { ops, calls } = fakeOps(memory);
    expect(await archive("Global/a.jpg", ops)).toEqual({
      status: "FAILED",
      message: "A file with this name is already archived at Archived/Global/a.jpg.",
    });
    expect(calls.some((c) => c.startsWith("copy") || c.startsWith("remove"))).toBe(false);
    expect(await memory.exists("Global/a.jpg")).toBe(true);
  });

  it("archives every file under a folder, then its placeholders", async () => {
    const memory = drive(["Global/trip/", "Global/trip/a.jpg", "Global/trip/day 2/", "Global/trip/day 2/b.jpg", "Global/other.jpg"]);
    const { ops } = fakeOps(memory);
    expect(await archive("Global/trip/", ops)).toEqual({ status: "COMPLETE" });
    expect(await memory.listKeys("Global/")).toEqual(["Global/other.jpg"]);
    expect(await memory.listKeys("Archived/")).toEqual(["Archived/Global/trip/a.jpg", "Archived/Global/trip/day 2/b.jpg"]);
  });

  it("leaves the original untouched when the copy fails", async () => {
    const memory = drive(["Global/a.jpg"]);
    const { ops, calls } = fakeOps(memory, { copy: () => true });
    expect(await archive("Global/a.jpg", ops)).toEqual({ status: "FAILED", message: "Couldn't archive it (copy denied). The file wasn't touched." });
    expect(calls.some((c) => c.startsWith("remove"))).toBe(false);
    expect(await memory.exists("Global/a.jpg")).toBe(true);
  });

  it("says the file is in both places when the original can't be removed", async () => {
    const memory = drive(["Global/a.jpg"]);
    const { ops } = fakeOps(memory, { remove: () => true });
    expect(await archive("Global/a.jpg", ops)).toEqual({
      status: "FAILED",
      message: "Archived, but the original couldn't be removed (remove denied), so it's in both places.",
    });
    expect(await memory.exists("Archived/Global/a.jpg")).toBe(true);
  });

  it("in a folder, reports the files that failed and keeps the placeholders", async () => {
    const memory = drive(["Global/trip/", "Global/trip/a.jpg", "Global/trip/b.jpg", "Archived/Global/trip/b.jpg"]);
    const { ops } = fakeOps(memory);
    const outcome = await archive("Global/trip/", ops);
    expect(outcome).toEqual({
      status: "FAILED",
      message: "1 of 2 files weren't archived. b.jpg: A file with this name is already archived at Archived/Global/trip/b.jpg.",
    });
    expect(await memory.listKeys("Global/trip/")).toEqual(["Global/trip/", "Global/trip/b.jpg"]);
  });
});

describe("Archive's wording", () => {
  it("warns about retrieval time and the 180-day minimum before it starts", () => {
    expect(ARCHIVE_COPY.confirmMessage(2, [])).toBe(
      "Archive 2 items? Archived files take up to 48 hours to retrieve, and are billed for at least 180 days.",
    );
    expect(ARCHIVE_COPY.done({ COMPLETE: 1, FAILED: 1 })).toBe("1 item archived, 1 not archived.");
  });

  it("warns that files from a personal folder become visible to everyone who opens Archived (#208)", () => {
    expect(fromPersonalFolder([{ key: "Global/a.jpg" }, { key: "Personal/me@x.com/tax/" }])).toBe(true);
    expect(fromPersonalFolder([{ key: "Global/Personal/a.jpg" }, null, {}])).toBe(false);
    expect(ARCHIVE_COPY.confirmMessage(1, [{ key: "Personal/me@x.com/a.pdf" }])).toMatch(
      /Everyone who can open Archived will see files archived from your folder\.$/,
    );
    expect(ARCHIVE_COPY.confirmMessage(1, [{ key: "Global/a.jpg" }])).not.toMatch(/Everyone/);
  });
});

describe("retrieve (#131)", () => {
  const HOUR = 60 * 60 * 1000;
  let now = new Date("2026-12-07T00:00:00Z");
  const archived = () =>
    memoryDriveStorage(
      [
        { key: "Archived/Global/trip/a.jpg", body: "a", storageClass: "DEEP_ARCHIVE" },
        { key: "Archived/Global/trip/b.jpg", body: "b", storageClass: "DEEP_ARCHIVE" },
        { key: "Archived/Global/plain.txt", body: "p" },
      ],
      { now: () => now },
    );

  it("asks S3 for a Bulk retrieval kept for 7 days", async () => {
    const memory = archived();
    const { ops, calls } = fakeOps(memory);
    expect(await retrieve("Archived/Global/trip/a.jpg", ops)).toEqual({ status: "COMPLETE" });
    expect(calls).toContain('retrieve ["Archived/Global/trip/a.jpg",{"days":7,"tier":"Bulk"}]');
    expect((await memory.archiveStatus("Archived/Global/trip/a.jpg")).retrieval).toEqual({ state: "in-progress" });
  });

  it("skips files already being retrieved or already available, with a note, not an error", async () => {
    const memory = archived();
    const { ops, calls } = fakeOps(memory);
    await memory.retrieve("Archived/Global/trip/a.jpg", { days: 7, tier: "Bulk" });
    expect(await retrieve("Archived/Global/trip/a.jpg", ops)).toEqual({ status: "COMPLETE", message: "Already being retrieved." });
    now = new Date(now.getTime() + 49 * HOUR);
    const ready = await retrieve("Archived/Global/trip/a.jpg", ops);
    expect(ready.status).toBe("COMPLETE");
    expect(ready.message).toMatch(/^Already retrieved, available until /);
    expect(calls.filter((c) => c.startsWith("retrieve"))).toEqual([]);
  });

  it("retrieves every file under a folder and keeps the skipped ones' notes", async () => {
    const memory = archived();
    const { ops } = fakeOps(memory);
    await memory.retrieve("Archived/Global/trip/a.jpg", { days: 7, tier: "Bulk" });
    expect(await retrieve("Archived/Global/trip/", ops)).toEqual({ status: "COMPLETE", message: "a.jpg: Already being retrieved." });
    expect((await memory.archiveStatus("Archived/Global/trip/b.jpg")).retrieval).toEqual({ state: "in-progress" });
  });

  it("fails for a file that isn't in deep storage, and when S3 refuses", async () => {
    const memory = archived();
    expect(await retrieve("Archived/Global/plain.txt", fakeOps(memory).ops)).toEqual({
      status: "FAILED",
      message: "It isn't in deep storage, so there's nothing to retrieve.",
    });
    const { ops } = fakeOps(memory, { retrieve: () => true });
    expect(await retrieve("Archived/Global/trip/b.jpg", ops)).toEqual({ status: "FAILED", message: "Couldn't ask for it (retrieve denied)." });
    const missing = await retrieve("Archived/Global/gone.jpg", fakeOps(memory).ops);
    expect(missing.status).toBe("FAILED");
  });

  it("confirms first, since retrieval costs money, and lists the skipped files after", () => {
    expect(RETRIEVE_COPY.confirmMessage(3, [])).toBe(
      "Retrieve 3 items? They'll be ready to download in up to 48 hours and stay available for 7 days.",
    );
    const tasks = [
      { data: { key: "Archived/Global/a.jpg" }, status: "COMPLETE", message: "Already being retrieved." },
      { data: { key: "Archived/Global/b.jpg" }, status: "COMPLETE" },
      { data: { key: "Archived/Global/c.jpg" }, status: "FAILED", message: "denied" },
    ];
    expect(noteLines(tasks)).toEqual(["a.jpg: Already being retrieved."]);
  });
});

describe("unarchive (#132)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  let now = new Date("2026-12-07T00:00:00Z");
  const ready = { readyAt: new Date(now.getTime() - DAY), expiresAt: new Date(now.getTime() + 6 * DAY) };
  const drive = () =>
    memoryDriveStorage(
      [
        { key: "Archived/Global/a.jpg", body: "a", storageClass: "DEEP_ARCHIVE", retrieval: ready },
        { key: "Archived/Global/b.jpg", body: "b", storageClass: "DEEP_ARCHIVE" },
        { key: "Archived/Global/trip/c.jpg", body: "c", storageClass: "DEEP_ARCHIVE", retrieval: ready },
        { key: "Archived/Global/trip/d.jpg", body: "d", storageClass: "DEEP_ARCHIVE", retrieval: ready },
        { key: "Archived/Personal/mom@x.com/e.jpg", body: "e", storageClass: "DEEP_ARCHIVE", retrieval: ready },
        { key: "Global/taken.jpg", body: "t" },
        { key: "Archived/Global/taken.jpg", body: "t2", storageClass: "DEEP_ARCHIVE", retrieval: ready },
      ],
      { now: () => now },
    );
  const writer = canWriteAt({ globalWrite: true, personal: true, trash: false, archive: false }, "me@x.com");

  it("copies a retrieved file back, in STANDARD, then deletes the archived key", async () => {
    const memory = drive();
    const { ops, calls } = fakeOps(memory);
    expect(await unarchive("Archived/Global/a.jpg", ops, writer)).toEqual({ status: "COMPLETE" });
    expect(calls.indexOf('copy ["Archived/Global/a.jpg","Global/a.jpg"]')).toBeLessThan(calls.indexOf('remove "Archived/Global/a.jpg"'));
    expect((await memory.archiveStatus("Global/a.jpg")).storageClass).toBe("STANDARD");
    expect(await memory.exists("Archived/Global/a.jpg")).toBe(false);
  });

  it("leaves the archived version noncurrent behind a delete marker, for the 30-day rule to remove", async () => {
    const memory = drive();
    const { ops } = fakeOps(memory);
    expect(await unarchive("Archived/Global/a.jpg", ops, writer)).toEqual({ status: "COMPLETE" });
    const versions = (await memory.listVersions("Archived/Global/a.jpg")).filter((v) => v.key === "Archived/Global/a.jpg");
    expect(versions.map(({ isLatest, deleteMarker }) => ({ isLatest, deleteMarker }))).toEqual([
      { isLatest: true, deleteMarker: true },
      { isLatest: false, deleteMarker: false },
    ]);
  });

  it("refuses a file that isn't retrieved yet", async () => {
    const memory = drive();
    const { ops, calls } = fakeOps(memory);
    expect(await unarchive("Archived/Global/b.jpg", ops, writer)).toEqual({ status: "FAILED", message: "Retrieve it first (up to 48 hours)." });
    expect(calls.some((c) => c.startsWith("copy"))).toBe(false);
  });

  it("never overwrites a file at the original place", async () => {
    const memory = drive();
    const { ops } = fakeOps(memory);
    expect(await unarchive("Archived/Global/taken.jpg", ops, writer)).toEqual({
      status: "FAILED",
      message: "A file with this name is already at Global/taken.jpg.",
    });
    expect(new TextDecoder().decode(await memory.read("Global/taken.jpg"))).toBe("t");
  });

  it("refuses where the person can't write, with the same reasons Restore gives", async () => {
    const memory = drive();
    const { ops } = fakeOps(memory);
    const reader = canWriteAt({ globalWrite: false, personal: true, trash: false, archive: false }, "me@x.com");
    expect(await unarchive("Archived/Global/a.jpg", ops, reader)).toEqual({
      status: "FAILED",
      message: "You can't add files to the shared drive, so you can't restore it there.",
    });
    expect(await unarchive("Archived/Personal/mom@x.com/e.jpg", ops, writer)).toEqual({
      status: "FAILED",
      message: "It was in mom@x.com's personal folder, which only they can write to.",
    });
  });

  it("unarchives every file under a folder, with a summary of what wasn't", async () => {
    const memory = drive();
    const { ops } = fakeOps(memory);
    expect(await unarchive("Archived/Global/trip/", ops, writer)).toEqual({ status: "COMPLETE" });
    expect(await memory.listKeys("Global/trip/")).toEqual(["Global/trip/c.jpg", "Global/trip/d.jpg"]);
    expect(await memory.listKeys("Archived/Global/trip/")).toEqual([]);
    const partly = await unarchive("Archived/Global/", ops, writer);
    expect(partly.status).toBe("FAILED");
    expect(partly.message).toMatch(/^2 of 3 files weren't unarchived\. b\.jpg: Retrieve it first/);
  });

  it("says the file is in both places when the archived copy can't be removed", async () => {
    const memory = drive();
    const { ops } = fakeOps(memory, { remove: () => true });
    expect(await unarchive("Archived/Global/a.jpg", ops, writer)).toEqual({
      status: "FAILED",
      message: "Unarchived, but couldn't be removed from Archived (remove denied), so it's in both places.",
    });
  });

  it("warns about the early-deletion charge only when a copy may be younger than 180 days", () => {
    now = new Date("2026-12-07T00:00:00Z");
    const old = { type: "FILE", lastModified: new Date(now.getTime() - 200 * DAY) };
    const young = { type: "FILE", lastModified: new Date(now.getTime() - 10 * DAY) };
    expect(mayChargeEarlyDeletion([old], now)).toBe(false);
    expect(mayChargeEarlyDeletion([old, young], now)).toBe(true);
    expect(mayChargeEarlyDeletion([{ type: "FOLDER" }], now)).toBe(true);
    expect(UNARCHIVE_COPY.confirmMessage(1, [{ type: "FOLDER" }])).toMatch(/early-deletion charge/);
    expect(UNARCHIVE_COPY.done({ COMPLETE: 2, FAILED: 1 })).toBe("2 items unarchived, 1 not.");
  });
});
