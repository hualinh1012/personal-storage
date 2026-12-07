variable "project" {
  type    = string
  default = "family-drive"
}

# The only account this stack may touch: the provider refuses any other, so the
# old account (084519186805) can't be deployed by mistake. aws-shared-infra's
# sign-in lives here too.
variable "account_id" {
  type    = string
  default = "160767496912"
}

variable "region" {
  type    = string
  default = "ap-southeast-1"
}

# The aws-shared-infra stack's name prefix: its user pool and identity pool are both
# named this (shared_signin.tf).
variable "shared_project" {
  type    = string
  default = "shared-infra"
}

# Local dev server origin (e.g. http://localhost:5173). Empty in production, so
# the deployed app trusts only its own origin (issue #57): set it in
# infra/terraform.tfvars (or TF_VAR_dev_origin) only while developing locally.
# When set, it is added to the files bucket's CORS origins. Sign-in from it also
# needs it in aws-shared-infra's callback_origins for this app.
variable "dev_origin" {
  description = "Local dev server origin trusted by the files bucket CORS. Empty (the default) in production."
  type        = string
  default     = ""

  validation {
    condition     = var.dev_origin == "" || can(regex("^https?://[^/]+$", var.dev_origin))
    error_message = "dev_origin must be empty or an origin like http://localhost:5173 (scheme and host, no path or trailing slash)."
  }
}

# Content Security Policy (issue #55): false sends it as
# Content-Security-Policy-Report-Only (logged, nothing blocked); set true once
# every check in docs/deployment.md shows no violation in the browser console.
variable "csp_enforce" {
  description = "Enforce the Content Security Policy instead of sending it report-only."
  type        = bool
  default     = false
}
