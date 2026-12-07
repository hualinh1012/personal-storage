import { describe, expect, it } from "vitest";
import { archive, archivedKey, unarchivedKey, type ArchiveOps } from "../src/archive/archive";
import { ARCHIVE_COPY } from "../src/archive/ArchiveViews";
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
    expect(ARCHIVE_COPY.confirmMessage(2)).toBe(
      "Archive 2 items? Archived files take up to 48 hours to retrieve, and are billed for at least 180 days.",
    );
    expect(ARCHIVE_COPY.done({ COMPLETE: 1, FAILED: 1 })).toBe("1 item archived, 1 not archived.");
  });
});
