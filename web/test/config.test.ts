import { afterEach, describe, expect, it, vi } from "vitest";
import { googleImportConfig, loadConfig, parseConfig, toAmplifyOutputs, type AppConfig, type RawConfig } from "../src/config";

const raw: RawConfig = {
  region: "ap-southeast-1",
  userPoolId: "ap-southeast-1_abc123",
  userPoolClientId: "client123",
  cognitoDomain: "family-drive.auth.ap-southeast-1.amazoncognito.com",
  identityPoolId: "ap-southeast-1:00000000-0000-0000-0000-000000000000",
  filesBucket: "family-drive-files",
  appUrl: "https://d111111abcdef8.cloudfront.net",
  googleClientId: "123-abc.apps.googleusercontent.com",
  googleApiKey: "AIzaTestKey",
  googleProjectNumber: "123",
  deletedRetentionDays: "30",
};

const c: AppConfig = {
  region: raw.region,
  userPoolId: raw.userPoolId,
  userPoolClientId: raw.userPoolClientId,
  cognitoDomain: raw.cognitoDomain,
  identityPoolId: raw.identityPoolId,
  filesBucket: raw.filesBucket,
  appUrl: raw.appUrl,
  googleImport: { clientId: raw.googleClientId, apiKey: raw.googleApiKey, projectNumber: raw.googleProjectNumber },
  deletedRetentionDays: 30,
};

describe("toAmplifyOutputs", () => {
  const o = toAmplifyOutputs(c, "http://localhost:5173");

  it("maps auth", () => {
    expect(o.version).toBe("1.4");
    expect(o.auth.aws_region).toBe(c.region);
    expect(o.auth.user_pool_id).toBe(c.userPoolId);
    expect(o.auth.user_pool_client_id).toBe(c.userPoolClientId);
    expect(o.auth.identity_pool_id).toBe(c.identityPoolId);
    expect(o.auth.oauth.domain).toBe(c.cognitoDomain);
    expect(o.auth.oauth.identity_providers).toEqual(["GOOGLE"]);
    expect(o.auth.oauth.response_type).toBe("code");
    expect(o.auth.oauth.scopes).toEqual(["openid", "email", "profile"]);
    expect(o.auth.oauth.redirect_sign_in_uri).toEqual(["http://localhost:5173/"]);
    expect(o.auth.oauth.redirect_sign_out_uri).toEqual(["http://localhost:5173/"]);
  });

  it("maps storage", () => {
    expect(o.storage.aws_region).toBe(c.region);
    expect(o.storage.bucket_name).toBe(c.filesBucket);
    expect(o.storage.buckets[0].name).toBe("drive");
    expect(o.storage.buckets[0].bucket_name).toBe(c.filesBucket);
    expect(o.storage.buckets[0].aws_region).toBe(c.region);
    expect(o.storage.buckets[0].paths).toEqual({
      "Global/*": { authenticated: ["get", "list", "write", "delete"] },
    });
  });
});

describe("loadConfig", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches /config.json and returns it parsed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => raw });
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadConfig()).resolves.toEqual(c);
    expect(fetchMock).toHaveBeenCalledWith("/config.json", { cache: "no-store" });
  });

  it("throws when the file is missing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    await expect(loadConfig()).rejects.toThrow(/config\.json/);
  });

  it("explains a non-JSON body (e.g. the SPA fallback page served instead)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => JSON.parse("<!doctype html>") }),
    );
    await expect(loadConfig()).rejects.toThrow(/config\.json is not valid JSON/);
  });

  it("names a missing or empty key", async () => {
    const { userPoolId: _omit, ...missing } = raw;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => missing }));
    await expect(loadConfig()).rejects.toThrow("config.json is missing userPoolId");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...raw, filesBucket: "" }) }));
    await expect(loadConfig()).rejects.toThrow("config.json is missing filesBucket");
  });
});

describe("parseConfig", () => {
  it("requires every key, including the Google and retention ones", () => {
    for (const key of Object.keys(raw) as (keyof RawConfig)[]) {
      const { [key]: _omit, ...missing } = raw;
      expect(() => parseConfig(missing)).toThrow(`config.json is missing ${key}`);
      expect(() => parseConfig({ ...raw, [key]: "" })).toThrow(`config.json is missing ${key}`);
    }
  });

  it("rejects a body that isn't an object", () => {
    expect(() => parseConfig(null)).toThrow("config.json is missing region");
    expect(() => parseConfig("x")).toThrow("config.json is missing region");
  });

  it("sets googleImport to null while any Google value is CHANGE_ME", () => {
    expect(parseConfig({ ...raw, googleApiKey: "CHANGE_ME" }).googleImport).toBeNull();
  });

  it("parses the retention days, and an invalid number means no note rather than an error", () => {
    expect(parseConfig(raw).deletedRetentionDays).toBe(30);
    expect(parseConfig({ ...raw, deletedRetentionDays: "abc" }).deletedRetentionDays).toBeNull();
    expect(parseConfig({ ...raw, deletedRetentionDays: "0" }).deletedRetentionDays).toBeNull();
  });

  it("drops keys that aren't in the manifest", () => {
    expect(parseConfig({ ...raw, extra: "x" })).toEqual(c);
  });
});

describe("googleImportConfig", () => {
  it("returns the Google values when all are set", () => {
    expect(googleImportConfig(raw)).toEqual({
      clientId: raw.googleClientId,
      apiKey: raw.googleApiKey,
      projectNumber: raw.googleProjectNumber,
    });
  });

  it("is null when any value is the CHANGE_ME placeholder", () => {
    for (const key of ["googleClientId", "googleApiKey", "googleProjectNumber"] as const) {
      expect(googleImportConfig({ ...raw, [key]: "CHANGE_ME" })).toBeNull();
    }
  });

  it("is null when any value is blank", () => {
    expect(googleImportConfig({ ...raw, googleApiKey: "" })).toBeNull();
    expect(googleImportConfig({ ...raw, googleProjectNumber: "  " })).toBeNull();
  });
});
