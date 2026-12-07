# Sign-in is shared with other products (ADR 0023): the user pool, its Google provider,
# hosted domain, the trigger Lambdas and the identity pool belong to the aws-shared-infra
# repository, in this account. This stack only finds them by name, like the foundation's
# resources (foundation_inputs.tf), and never changes them. Family Drive's own part is its
# app client (named var.project), its SSM allowlist /shared-infra/apps/<project>/... and
# the authenticated role in identity.tf, which the shared identity pool hands out.
#
# Destroying the shared root stack gives these NEW IDs: re-run this pipeline afterwards so
# config.json and the role's trust follow.

data "aws_cognito_user_pools" "shared" {
  name = var.shared_project
}

locals {
  shared_user_pool_ids = tolist(data.aws_cognito_user_pools.shared.ids)
}

data "aws_cognito_user_pool" "shared" {
  # Index 0 so an empty or ambiguous lookup reaches the precondition below, which says
  # what is wrong, instead of failing here.
  user_pool_id = try(local.shared_user_pool_ids[0], "missing")

  lifecycle {
    precondition {
      condition     = length(local.shared_user_pool_ids) == 1
      error_message = "Expected exactly one Cognito user pool named \"${var.shared_project}\" in this account, found ${length(local.shared_user_pool_ids)}. Apply aws-shared-infra first."
    }
  }
}

data "aws_cognito_user_pool_clients" "shared" {
  user_pool_id = data.aws_cognito_user_pool.shared.id
}

locals {
  # aws-shared-infra names each product's app client after the app.
  app_client_index = index(data.aws_cognito_user_pool_clients.shared.client_names, var.project)
  app_client_id    = data.aws_cognito_user_pool_clients.shared.client_ids[local.app_client_index]

  # The shared pool's custom domain (auth.linhwas.dev, aws-shared-infra custom_domain.tf), not
  # its amazoncognito.com prefix domain. config.json and the CSP both take it from here.
  cognito_domain = data.aws_cognito_user_pool.shared.custom_domain
}

# Read for its callback URLs (check below); the precondition guards cognito_domain.
data "aws_cognito_user_pool_client" "app" {
  user_pool_id = data.aws_cognito_user_pool.shared.id
  client_id    = local.app_client_id

  lifecycle {
    precondition {
      condition     = local.cognito_domain != null && local.cognito_domain != ""
      error_message = "The shared user pool \"${var.shared_project}\" has no custom sign-in domain. Apply aws-shared-infra (custom_domain.tf) first."
    }
  }
}

data "aws_cognito_identity_pool" "shared" {
  identity_pool_name = var.shared_project
}

# The app client's callback URLs are set in aws-shared-infra (var.apps[<project>]
# .callback_origins), not here. Sign-in fails with redirect_mismatch at an origin they
# don't list, so say so on every plan; a warning, not an error, so the app can still be
# deployed at a new address before aws-shared-infra lists it.
check "app_url_is_a_shared_callback" {
  assert {
    condition     = contains(data.aws_cognito_user_pool_client.app.callback_urls, "${local.app_url}/")
    error_message = "Sign-in won't work at ${local.app_url}: add it to apps.${var.project}.callback_origins in aws-shared-infra (variables.tf) and apply that stack."
  }
}
