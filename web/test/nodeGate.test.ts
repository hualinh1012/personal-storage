/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The Node gate that ci/app-env.sh runs. Spawned, not imported, so the test covers the
// exit code and message the shell sees, on whatever Node runs the test.
const gate = fileURLToPath(new URL("../../ci/check-node.mjs", import.meta.url));

function check(version: string) {
  return spawnSync(process.execPath, [gate, version], { encoding: "utf8" });
}

describe("ci/check-node.mjs (Node gate)", () => {
  it.each(["22.23.4", "24.14.9", "25.0.0", "25.9.1"])("rejects %s", (version) => {
    const result = check(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Node >= 24.15");
    expect(result.stderr).toContain(`found v${version}`);
  });

  it.each(["24.15.0", "24.22.3", "26.0.0", "26.13.1", "27.0.0"])("accepts %s", (version) => {
    const result = check(version);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`node v${version}`);
  });
});
