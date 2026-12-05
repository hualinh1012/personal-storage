import { DRIVE_PREFIX } from "./locationPolicy";

import configKeys from "./configKeys.json";
import { parseRetentionDays } from "./trash/retention";

/** A config.json key. The keys, and the Terraform outputs they come from, are listed once in configKeys.json. */
export type ConfigKey = keyof typeof configKeys;

/** config.json as written by scripts/write-config.sh: every key a non-empty string. */
export type RawConfig = Record<ConfigKey, string>;

/** config.json, parsed. */
export interface AppConfig {
  region: string;
  userPoolId: string;
  userPoolClientId: string;
  cognitoDomain: string;
  identityPoolId: string;
  filesBucket: string;
  appUrl: string;
  // Google Drive import, or null while any of its values is still CHANGE_ME (the drive then says so).
  googleImport: GoogleImportConfig | null;
  // Days files stay in Deleted/ (issue #25), or null when the value isn't a positive whole number (no note).
  deletedRetentionDays: number | null;
}

export interface GoogleImportConfig {
  clientId: string;
  apiKey: string;
  projectNumber: string;
}

const PLACEHOLDER = "CHANGE_ME";

function usable(v: string | undefined): v is string {
  return typeof v === "string" && v.trim() !== "" && v.trim() !== PLACEHOLDER;
}

/** The Google values the import needs, or null while Google import isn't set up. */
export function googleImportConfig(c: RawConfig): GoogleImportConfig | null {
  const { googleClientId: clientId, googleApiKey: apiKey, googleProjectNumber: projectNumber } = c;
  if (!usable(clientId) || !usable(apiKey) || !usable(projectNumber)) return null;
  return { clientId, apiKey, projectNumber };
}

const CONFIG_KEYS = Object.keys(configKeys) as ConfigKey[];

/** Checks that every key in configKeys.json is a non-empty string, then parses the values. */
export function parseConfig(raw: unknown): AppConfig {
  const obj = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  for (const key of CONFIG_KEYS) {
    if (typeof obj[key] !== "string" || obj[key] === "") {
      throw new Error(`config.json is missing ${key}`);
    }
  }
  const c = obj as RawConfig;
  return {
    region: c.region,
    userPoolId: c.userPoolId,
    userPoolClientId: c.userPoolClientId,
    cognitoDomain: c.cognitoDomain,
    identityPoolId: c.identityPoolId,
    filesBucket: c.filesBucket,
    appUrl: c.appUrl,
    googleImport: googleImportConfig(c),
    deletedRetentionDays: parseRetentionDays(c.deletedRetentionDays),
  };
}

export async function loadConfig(): Promise<AppConfig> {
  const res = await fetch("/config.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to load /config.json (HTTP ${res.status})`);

  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    // CloudFront serves index.html for missing paths, so a missing file can arrive as HTML.
    throw new Error("config.json is not valid JSON (was it deployed? see scripts/write-config.sh)");
  }
  return parseConfig(raw);
}

/** Gen 2-shaped outputs object, accepted by Amplify.configure (any version starting with "1"). */
export function toAmplifyOutputs(c: AppConfig, origin: string) {
  const redirect = [`${origin}/`];
  return {
    version: "1.4",
    auth: {
      aws_region: c.region,
      user_pool_id: c.userPoolId,
      user_pool_client_id: c.userPoolClientId,
      identity_pool_id: c.identityPoolId,
      oauth: {
        identity_providers: ["GOOGLE"],
        domain: c.cognitoDomain,
        scopes: ["openid", "email", "profile"],
        redirect_sign_in_uri: redirect,
        redirect_sign_out_uri: redirect,
        response_type: "code",
      },
    },
    storage: {
      aws_region: c.region,
      bucket_name: c.filesBucket,
      buckets: [
        {
          name: "drive",
          bucket_name: c.filesBucket,
          aws_region: c.region,
          paths: { [`${DRIVE_PREFIX}*`]: { authenticated: ["get", "list", "write", "delete"] } },
        },
      ],
    },
  };
}
