/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import configKeys from "../src/configKeys.json";

// scripts/write-config.sh, run as a process against a `terraform output -json` fixture.
const script = fileURLToPath(new URL("../../scripts/write-config.sh", import.meta.url));
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/tf-output.json", import.meta.url), "utf8"),
) as Record<string, { value: unknown }>;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "write-config-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(tfOutput: Record<string, unknown>) {
  const input = join(dir, "tf-output.json");
  const out = join(dir, "public", "config.json");
  writeFileSync(input, JSON.stringify(tfOutput));
  const r = spawnSync("bash", [script], {
    env: { ...process.env, TF_OUTPUT_JSON_FILE: input, CONFIG_JSON_OUT: out },
    encoding: "utf8",
  });
  return { status: r.status, stderr: r.stderr, out };
}

describe("write-config.sh", () => {
  it("has a fixture output for every output the manifest names", () => {
    for (const tfName of Object.values(configKeys)) expect(fixture).toHaveProperty(tfName);
  });

  it("writes every manifest key from a complete output, ignoring other outputs", () => {
    const { status, stderr, out } = run(fixture);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    const expected = Object.fromEntries(
      Object.entries(configKeys).map(([key, tfName]) => [key, fixture[tfName].value]),
    );
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(expected);
  });

  for (const tfName of Object.values(configKeys)) {
    it(`fails naming ${tfName} when it's missing or empty, and writes nothing`, () => {
      const { [tfName]: _omit, ...missing } = fixture;
      for (const tfOutput of [missing, { ...fixture, [tfName]: { ...fixture[tfName], value: "" } }]) {
        const { status, stderr, out } = run(tfOutput);
        expect(status).not.toBe(0);
        expect(stderr).toContain(`Missing or empty Terraform output: ${tfName}`);
        expect(existsSync(out)).toBe(false);
        expect(existsSync(`${out}.tmp`)).toBe(false);
      }
    });
  }
});
