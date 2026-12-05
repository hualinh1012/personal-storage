#!/usr/bin/env bash
# Creates or updates the retained foundation stack. Run from an admin machine
# (AWS CLI signed in to the target account) before the first pipeline run, and
# again whenever infra/foundation changes. Safe to re-run.
# Asks for confirmation before applying; set AUTO_APPROVE=1 in a pipeline.
#
# First run: the state bucket doesn't exist yet, so the stack is applied with
# local state and the state is then migrated into the new bucket.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="${PROJECT:-family-drive}"
REGION="${REGION:-ap-southeast-1}"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="${PROJECT}-tfstate-${ACCOUNT_ID}"
OVERRIDE="$DIR/backend_override.tf"

tf() { terraform -chdir="$DIR" "$@"; }

# Existence checks that treat only "not found" as absent; any other error
# (e.g. AccessDenied) stops the script instead of being mistaken for "absent".
param_exists() {
  local out
  if out="$(aws ssm get-parameter --region "$REGION" --name "$1" 2>&1 >/dev/null)"; then return 0; fi
  if grep -q ParameterNotFound <<<"$out"; then return 1; fi
  echo "$out" >&2
  exit 1
}
bucket_exists() {
  local out
  if out="$(aws s3api head-bucket --bucket "$1" 2>&1 >/dev/null)"; then return 0; fi
  if grep -qE '\(404\)|Not Found' <<<"$out"; then return 1; fi
  echo "$out" >&2
  exit 1
}

policy_exists() {
  local out
  if out="$(aws iam get-policy --policy-arn "$1" 2>&1 >/dev/null)"; then return 0; fi
  if grep -q NoSuchEntity <<<"$out"; then return 1; fi
  echo "$out" >&2
  exit 1
}

budget_exists() {
  local out
  if out="$(aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name "$1" 2>&1 >/dev/null)"; then return 0; fi
  if grep -q NotFoundException <<<"$out"; then return 1; fi
  echo "$out" >&2
  exit 1
}

import_if_missing() { # <address> <import id>
  if ! tf state show "$1" >/dev/null 2>&1; then
    echo "Importing existing $2 into $1"
    tf import -input=false "$1" "$2"
  fi
}

# Adopt resources that exist but aren't in state: SSM parameters, the
# boundary policy or the monthly budget created by hand, or buckets left behind by a first run that failed part-way (its local
# state is lost with the build container).
import_existing() {
  local name
  # Must match the aws_ssm_parameter resources in ssm.tf; ci/check-ssm-list.sh (CI) enforces it.
  for name in google_client_id google_client_secret allowed_emails access google_api_key google_project_number budget_alert_email deleted_retention_days custom_domain certificate_arn hosted_zone_id; do
    if param_exists "/${PROJECT}/${name}"; then
      import_if_missing "aws_ssm_parameter.${name}" "/${PROJECT}/${name}"
    fi
  done
  if bucket_exists "${PROJECT}-files-${ACCOUNT_ID}"; then
    import_if_missing aws_s3_bucket.files "${PROJECT}-files-${ACCOUNT_ID}"
  fi
  if bucket_exists "$BUCKET"; then
    import_if_missing aws_s3_bucket.tfstate "$BUCKET"
  fi
  local boundary="arn:aws:iam::${ACCOUNT_ID}:policy/${PROJECT}-boundary"
  if policy_exists "$boundary"; then
    import_if_missing aws_iam_policy.boundary "$boundary"
  fi
  if budget_exists "${PROJECT}-monthly"; then
    import_if_missing aws_budgets_budget.monthly "${ACCOUNT_ID}:${PROJECT}-monthly"
  fi
}

echo "Account ${ACCOUNT_ID}, state bucket ${BUCKET}"

if bucket_exists "$BUCKET"; then
  tf init -input=false -reconfigure -backend-config="bucket=${BUCKET}"
  import_existing
  tf apply ${AUTO_APPROVE:+-auto-approve}
else
  echo "State bucket not found: first run, applying with local state."
  trap 'rm -f "$OVERRIDE"' EXIT
  printf 'terraform {\n  backend "local" {}\n}\n' > "$OVERRIDE"
  tf init -input=false -reconfigure
  import_existing
  tf apply ${AUTO_APPROVE:+-auto-approve}
  rm -f "$OVERRIDE"
  echo "Migrating state into s3://${BUCKET}/foundation/terraform.tfstate"
  tf init -input=false -migrate-state -force-copy -backend-config="bucket=${BUCKET}"
  echo "State migrated. The local terraform.tfstate in ${DIR} is now a stale backup (git-ignored)."
fi

echo
echo "Next: set these by hand (Terraform creates them once and never overwrites them):"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/google_client_id --value '<client id>'"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/google_client_secret --value '<client secret>'"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/allowed_emails --value 'you@gmail.com,mom@gmail.com'"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/access --value '{\"you@gmail.com\": {\"global\": \"write\", \"personal\": true}}'"
echo "  # Google Drive import (optional; see docs/deployment.md):"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/google_api_key --value '<browser API key>'"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/google_project_number --value '<project number>'"
echo "  # Monthly budget alerts (optional; run the foundation again after setting it):"
echo "  aws ssm put-parameter --region ${REGION} --overwrite --name /${PROJECT}/budget_alert_email --value 'you@gmail.com'"
echo
echo "Terraform owns /${PROJECT}/custom_domain, certificate_arn, hosted_zone_id and deleted_retention_days."
echo "  Change them in infra/foundation/main.tf, commit and merge the change, then run the foundation"
echo "  pipeline (docs/deployment.md). Do not set them with put-parameter: the next foundation run"
echo "  overwrites them. Check what was written:"
echo "  aws ssm get-parameters --region ${REGION} --names /${PROJECT}/custom_domain /${PROJECT}/certificate_arn /${PROJECT}/hosted_zone_id /${PROJECT}/deleted_retention_days --query 'Parameters[].[Name,Value]' --output table"
