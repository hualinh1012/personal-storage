#!/usr/bin/env bash
# Uploads a SARIF file (a Trivy report) to GitHub code scanning, so its findings show under
# Security → Code scanning. Used by ci.yml's scan jobs (#22). It calls the REST API with the
# runner's own gh instead of github/codeql-action/upload-sarif: no third-party action, the same
# choice as the pinned Trivy binary (ADR 0016).
#
#   bash ci/upload-sarif.sh <sarif-file> <category>
#
# Needs GH_TOKEN (the job's token, with security-events: write), GITHUB_REPOSITORY and
# GITHUB_REF (set by Actions). Run it in the checkout: the commit is HEAD, which is the
# commit the scan read (a pull request's merge commit, or the commit deploy.yml checks).
# <category> keeps the uploads apart: each category replaces only its own previous results.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <sarif-file> <category>" >&2
  exit 2
fi

SARIF="$1"
CATEGORY="$2"
: "${GITHUB_REPOSITORY:?set by GitHub Actions}"
: "${GITHUB_REF:?set by GitHub Actions}"

sha="$(git rev-parse HEAD)"
body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# The category is the part of runs[].automationDetails.id before the last slash. The API wants
# the SARIF gzipped and base64-encoded, on one line.
jq --arg id "${CATEGORY}/" '.runs[].automationDetails.id = $id' "$SARIF" | gzip -c | base64 -w0 \
  | jq -Rn --arg sha "$sha" --arg ref "$GITHUB_REF" '{commit_sha: $sha, ref: $ref, sarif: input}' >"$body"

gh api --method POST "repos/${GITHUB_REPOSITORY}/code-scanning/sarifs" --input "$body" --jq '"Uploaded: " + .url'
echo "Category ${CATEGORY}, commit ${sha}, ref ${GITHUB_REF}"
