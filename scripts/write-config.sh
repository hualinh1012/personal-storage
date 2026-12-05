#!/usr/bin/env bash
# Writes web/public/config.json from Terraform outputs.
# The keys and the outputs they come from are listed once, in web/src/configKeys.json,
# which the SPA's loadConfig() reads too. Every output must be a non-empty string.
# Usage: scripts/write-config.sh
# Testing: TF_OUTPUT_JSON_FILE=<file> reads `terraform output -json` from a file instead of running terraform.
#          CONFIG_JSON_OUT=<file> writes there instead of web/public/config.json.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${CONFIG_JSON_OUT:-$ROOT/web/public/config.json}"
MANIFEST="$ROOT/web/src/configKeys.json"

if [[ -n "${TF_OUTPUT_JSON_FILE:-}" ]]; then
  TF_JSON="$(cat "$TF_OUTPUT_JSON_FILE")"
else
  TF_JSON="$(terraform -chdir="$ROOT/infra" output -json)"
fi

trap 'rm -f "$OUT.tmp"' EXIT
mkdir -p "$(dirname "$OUT")"
printf '%s' "$TF_JSON" | node -e '
const fs = require("fs");
const out = JSON.parse(fs.readFileSync(0, "utf8"));
const map = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const cfg = {};
for (const [key, tfName] of Object.entries(map)) {
  const v = out[tfName] && out[tfName].value;
  if (typeof v !== "string" || v === "") {
    console.error("Missing or empty Terraform output: " + tfName);
    process.exit(1);
  }
  cfg[key] = v;
}
process.stdout.write(JSON.stringify(cfg, null, 2) + "\n");
' "$MANIFEST" > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
echo "Wrote $OUT"
