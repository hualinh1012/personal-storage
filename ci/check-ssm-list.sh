#!/usr/bin/env bash
# Offline check: the SSM parameter names in import_existing()'s list in
# infra/foundation/bootstrap.sh match the aws_ssm_parameter resources in
# infra/foundation/ssm.tf. A parameter missing from the list isn't adopted when it
# was created by hand, and the foundation apply fails with "already exists" (#134).
# Usage: ci/check-ssm-list.sh [ssm.tf] [bootstrap.sh]   (defaults: the repo files)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ssm_tf="${1:-$root/infra/foundation/ssm.tf}"
bootstrap="${2:-$root/infra/foundation/bootstrap.sh}"

fail() {
  echo "check-ssm-list: $*" >&2
  exit 1
}

[[ -r "$ssm_tf" ]] || fail "cannot read $ssm_tf"
[[ -r "$bootstrap" ]] || fail "cannot read $bootstrap"

tf_names="$(sed -nE 's/^resource "aws_ssm_parameter" "([A-Za-z0-9_-]+)".*/\1/p' "$ssm_tf" | sort -u)"
[[ -n "$tf_names" ]] || fail "no aws_ssm_parameter resources found in $ssm_tf"

loop_lines="$(grep -E '^[[:space:]]*for name in .*; do[[:space:]]*$' "$bootstrap" || true)"
loop_count="$(grep -c . <<<"$loop_lines" || true)"
[[ "$loop_count" == 1 ]] ||
  fail "list not found: expected exactly one 'for name in ...; do' line in $bootstrap, found $loop_count"

list_names="$(sed -E 's/^[[:space:]]*for name in (.*); do[[:space:]]*$/\1/' <<<"$loop_lines" |
  tr -s '[:space:]' '\n' | sed '/^$/d' | sort -u)"
[[ -n "$list_names" ]] || fail "the 'for name in' list in $bootstrap is empty"

missing="$(comm -23 <(echo "$tf_names") <(echo "$list_names"))"
extra="$(comm -13 <(echo "$tf_names") <(echo "$list_names"))"

if [[ -n "$missing" || -n "$extra" ]]; then
  [[ -z "$missing" ]] || echo "In ssm.tf but not in bootstrap.sh's list: $(echo "$missing" | tr '\n' ' ')" >&2
  [[ -z "$extra" ]] || echo "In bootstrap.sh's list but not in ssm.tf: $(echo "$extra" | tr '\n' ' ')" >&2
  fail "make the list in import_existing() (infra/foundation/bootstrap.sh) match the aws_ssm_parameter resources in infra/foundation/ssm.tf"
fi

echo "SSM parameter list OK ($(grep -c . <<<"$tf_names") names)"
