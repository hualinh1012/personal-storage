# The Cognito domain is fixed: family-drive-<account id>

> Superseded 2026-12-08 by [0025](0025-sign-in-at-the-shared-custom-domain.md): Family Drive signs in at the shared user pool's custom domain `auth.linhwas.dev`, not at a `<name>-<account id>` prefix domain.

> Amended by [0023](0023-sign-in-moves-to-aws-shared-infra.md): sign-in, the allowlist, access levels and budgets now live in `aws-shared-infra` (SSM `/shared-infra/apps/family-drive/...`), in account `160767496912`.

Google only accepts sign-in redirects to the URIs registered on the OAuth client by hand, and Cognito's redirect URI is built from its domain. The domain used to carry a random Terraform suffix, so every rebuild of the app stack broke Google sign-in with `redirect_uri_mismatch`. It's now `family-drive-<account id>`: unique in the region and stable across rebuilds.

## Consequences

Switching from the random suffix needed a one-time update of the redirect URI in Google Cloud (November 2026). Moving to another AWS account changes the domain again.
