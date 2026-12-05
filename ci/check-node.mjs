// Node gate for ci/app-env.sh. The toolchain (vite 8, vitest 5, jsdom 31) supports
// Node 24.15+ and 26+; 25.x is outside jsdom 31's range, so it is rejected too.
// Usage: node ci/check-node.mjs [version]   (defaults to the running Node)
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function nodeSupported(version) {
  const [major, minor] = version.replace(/^v/, "").split(".").map(Number);
  return major === 24 ? minor >= 15 : major >= 26;
}

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const found = process.argv[2] ?? process.version;
  const shown = found.startsWith("v") ? found : `v${found}`;
  if (nodeSupported(found)) {
    console.log("node " + shown);
  } else {
    console.error(
      "Node >= 24.15 (24.x) or >= 26 required (vite 8 / vitest 5 / jsdom 31), found " + shown,
    );
    process.exit(1);
  }
}
