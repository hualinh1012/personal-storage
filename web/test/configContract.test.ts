/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import configKeys from "../src/configKeys.json";

// The offline "caught before apply" check (#42): every Terraform output the config manifest
// names must be declared in infra/outputs.tf. ci.yml runs it, and deploy.yml runs ci.yml first.
const outputsTf = readFileSync(new URL("../../infra/outputs.tf", import.meta.url), "utf8");
const declared = new Set([...outputsTf.matchAll(/^output\s+"([^"]+)"/gm)].map((m) => m[1]));

describe("config manifest (web/src/configKeys.json)", () => {
  it("finds the outputs in infra/outputs.tf", () => {
    expect(declared.size).toBeGreaterThan(0);
  });

  it.each(Object.entries(configKeys))("%s comes from output %s, which infra/outputs.tf declares", (_key, tfName) => {
    expect(declared).toContain(tfName);
  });

  it("names each output once", () => {
    const names = Object.values(configKeys);
    expect(new Set(names).size).toBe(names.length);
  });
});
