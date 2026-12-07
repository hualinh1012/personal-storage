# shellcheck shell=bash
# Sourced (not executed) by ci/apply-app.sh and ci/destroy-app.sh.
# Checks the toolchain. Terraform reads its inputs itself: the foundation's SSM
# values (infra/foundation_inputs.tf) and the shared sign-in from aws-shared-infra
# (infra/shared_signin.tf).
# Expects ROOT to be set by the caller.

export TF_IN_AUTOMATION=true TF_INPUT=0

terraform version
node "$ROOT/ci/check-node.mjs"
