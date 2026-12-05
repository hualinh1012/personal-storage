import { describe, expect, it } from "vitest";
import { isNotRetrieved, withRetrieval } from "../src/storage/driveStorage";
import { defaultRetrievalDelay, memoryDriveStorage } from "../src/storage/memoryStorage";
import { copySource, parseRestore, toStorageError } from "../src/storage/s3Storage";
import { driveStorageContract } from "./driveStorageContract";

driveStorageContract("in-memory adapter", () => ({ storage: memoryDriveStorage(), prefix: "Global/contract/" }));

describe("in-memory adapter", () => {
  it("removing the latest version uncovers the one before, like S3", async () => {
    const s = memoryDriveStorage([{ key: "a.txt", body: "one" }]);
    await s.write("a.txt", new TextEncoder().encode("two"), { contentType: "text/plain" });
    const [latest] = await s.listVersions("a.txt");
    await s.removeVersion(latest);
    expect(new TextDecoder().decode(await s.read("a.txt"))).toBe("one");
  });

  it("seeds sample files, with listing-only entries that have no content", async () => {
    const s = memoryDriveStorage([{ key: "Global/big.mp4", size: 120_000_000, contentType: "video/mp4" }]);
    expect(s.get("Global/big.mp4")?.size).toBe(120_000_000);
    expect((await s.listFolder("Global/")).files).toHaveLength(1);
    await expect(s.read("Global/big.mp4")).rejects.toThrow(/no content/);
  });
});

describe("in-memory adapter: Deep Archive retrieval over time", () => {
  const HOUR = 60 * 60 * 1000;
  const start = new Date("2026-12-01T00:00:00Z");
  const setup = () => {
    let t = start.getTime();
    const clock = { advance: (ms: number) => (t += ms) };
    const s = memoryDriveStorage([{ key: "Archived/a.txt", body: "old bytes", storageClass: "DEEP_ARCHIVE" }], {
      now: () => new Date(t),
    });
    return { s, clock, key: "Archived/a.txt" };
  };
  const text = (b: Uint8Array) => new TextDecoder().decode(b);

  it("is ready once the delay passes, until expiry: reads, and copies back as STANDARD", async () => {
    const { s, clock, key } = setup();
    await s.retrieve(key, { days: 2, tier: "Standard" });
    clock.advance(12 * HOUR - 1);
    expect((await s.archiveStatus(key)).retrieval).toEqual({ state: "in-progress" });
    clock.advance(1);
    const until = new Date(start.getTime() + 12 * HOUR + 48 * HOUR);
    expect(await s.archiveStatus(key)).toEqual({ storageClass: "DEEP_ARCHIVE", retrieval: { state: "ready", until } });
    expect((await s.listFolder("Archived/")).files[0]).toMatchObject({ storageClass: "DEEP_ARCHIVE", retrieval: { state: "ready", until } });
    expect(text(await s.read(key))).toBe("old bytes");
    await s.copy(key, "Global/a.txt");
    expect(await s.archiveStatus("Global/a.txt")).toEqual({ storageClass: "STANDARD" });
    expect(text(await s.read("Global/a.txt"))).toBe("old bytes");
  });

  it("is unreadable again after the retrieved copy expires", async () => {
    const { s, clock, key } = setup();
    await s.retrieve(key, { days: 1, tier: "Standard" });
    clock.advance(12 * HOUR + 24 * HOUR);
    expect(await s.archiveStatus(key)).toEqual({ storageClass: "DEEP_ARCHIVE" });
    expect(isNotRetrieved(await s.read(key).catch((e: unknown) => e))).toBe(true);
  });

  it("retrieving a ready copy extends its expiry from now", async () => {
    const { s, clock, key } = setup();
    await s.retrieve(key, { days: 1, tier: "Standard" });
    clock.advance(20 * HOUR);
    await s.retrieve(key, { days: 3, tier: "Bulk" });
    expect((await s.archiveStatus(key)).retrieval).toEqual({ state: "ready", until: new Date(start.getTime() + 20 * HOUR + 72 * HOUR) });
  });

  it("takes S3's time by default: Bulk 48 h, Standard 12 h", () => {
    expect(defaultRetrievalDelay("Bulk")).toBe(48 * HOUR);
    expect(defaultRetrievalDelay("Standard")).toBe(12 * HOUR);
  });

  it("uses the delay it's given, as the playground does", async () => {
    let t = 0;
    const s = memoryDriveStorage([{ key: "k", body: "x", storageClass: "DEEP_ARCHIVE" }], { now: () => new Date(t), retrievalDelay: () => 5000 });
    await s.retrieve("k", { days: 1, tier: "Bulk" });
    t = 5000;
    expect((await s.archiveStatus("k")).retrieval?.state).toBe("ready");
  });

  it("restoring an un-retrieved archived version is refused like a copy", async () => {
    const { s, key } = setup();
    await s.write(key, new TextEncoder().encode("new"), { contentType: "text/plain" });
    const [, archivedVersion] = await s.listVersions(key);
    expect(isNotRetrieved(await s.restoreVersion(archivedVersion).catch((e: unknown) => e))).toBe(true);
  });
});

describe("withRetrieval", () => {
  it("spreads the retrieval in when there is one, and omits the key altogether otherwise", () => {
    const retrieval = { state: "in-progress" } as const;
    expect(withRetrieval(retrieval)).toStrictEqual({ retrieval });
    expect(withRetrieval(undefined)).toStrictEqual({});
    expect(withRetrieval(undefined)).not.toHaveProperty("retrieval");
  });
});

describe("S3 adapter helpers", () => {
  it("builds CopySource with each key segment URL-encoded", () => {
    expect(copySource("b", "Global/Tết 2026/a+b & c.txt")).toBe("b/Global/T%E1%BA%BFt%202026/a%2Bb%20%26%20c.txt");
  });

  it("adds an encoded versionId to CopySource when copying a version", () => {
    expect(copySource("b", "Global/a b.txt", "3/L4kqtJl+cz")).toBe("b/Global/a%20b.txt?versionId=3%2FL4kqtJl%2Bcz");
  });

  it("maps SDK errors to one error type, keeping S3's wording", () => {
    const head404 = toStorageError({ name: "NotFound", message: "UnknownError", $metadata: { httpStatusCode: 404 } });
    expect([head404.kind, head404.message]).toEqual(["NotFound", "Not Found"]);
    expect(toStorageError({ name: "NoSuchKey", message: "The specified key does not exist." }).kind).toBe("NotFound");
    expect(toStorageError({ name: "NoSuchVersion", message: "The specified version does not exist." }).kind).toBe("NotFound");
    const denied = toStorageError({ name: "AccessDenied", message: "Access Denied", $metadata: { httpStatusCode: 403 } });
    expect([denied.kind, denied.message]).toEqual(["AccessDenied", "Access Denied"]);
    expect(toStorageError({ name: "Forbidden", message: "UnknownError", $metadata: { httpStatusCode: 403 } }).message).toBe("Access Denied");
    expect(toStorageError(new DOMException("The operation was aborted.", "AbortError")).kind).toBe("Aborted");
    expect(toStorageError({ name: "SlowDown", message: "Please reduce your request rate." })).toMatchObject({
      kind: "Other",
      message: "Please reduce your request rate.",
    });
  });

  it("maps S3's 403 InvalidObjectState to its own kind, before the 403 rule", () => {
    const archived = toStorageError({
      name: "InvalidObjectState",
      message: "The operation is not valid for the object's storage class",
      $metadata: { httpStatusCode: 403 },
    });
    expect([archived.kind, archived.message]).toEqual(["InvalidObjectState", "The operation is not valid for the object's storage class"]);
    expect(isNotRetrieved(archived)).toBe(true);
    expect(toStorageError({ name: "AccessDenied", message: "Access Denied", $metadata: { httpStatusCode: 403 } }).kind).toBe("AccessDenied");
  });

  it("parses the x-amz-restore header", () => {
    expect(parseRestore('ongoing-request="true"')).toEqual({ state: "in-progress" });
    expect(parseRestore('ongoing-request="false", expiry-date="Fri, 21 Dec 2012 00:00:00 GMT"')).toEqual({
      state: "ready",
      until: new Date(Date.UTC(2012, 11, 21)),
    });
    expect(parseRestore(undefined)).toBeUndefined();
    expect(parseRestore("")).toBeUndefined();
    expect(parseRestore("junk")).toBeUndefined();
    expect(parseRestore('ongoing-request="false", expiry-date="not a date"')).toBeUndefined();
  });
});
