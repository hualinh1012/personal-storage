# Sign-in moves to aws-shared-infra, in account 160767496912

> Amended 2026-12-08 by [0025](0025-sign-in-at-the-shared-custom-domain.md): Family Drive now signs in at the shared pool's custom domain `auth.linhwas.dev`, not `shared-infra-160767496912`.

Amends [0003](0003-allowlist-in-cognito-triggers.md), [0004](0004-retained-foundation-and-disposable-app-stack.md), [0005](0005-fixed-cognito-domain.md), [0010](0010-per-person-access-levels-in-ssm.md), [0018](0018-no-backup-copy-within-a-two-dollar-budget.md) and [0019](0019-usage-line-in-the-token-trigger.md). Issue #190 (step #193).

Other products will sign in the same way as Family Drive. The user pool, its Google provider and hosted domain, the pre sign-up and pre token generation triggers, the identity pool, the GitHub OIDC provider and the cost budgets now live in the separate repository `aws-shared-infra` (checked out, git-ignored, at `aws-shared-infra/`). The shared identity pool can only hand out roles in its own account (the enhanced flow Amplify uses won't assume a role in another account), so Family Drive moves with it, from `084519186805` to `160767496912`.

## Decision

- **`infra/` creates no sign-in resources.** `infra/shared_signin.tf` finds the user pool and identity pool named `shared-infra`, and the app client named `family-drive`, with data sources. The outputs and the `config.json` keys are unchanged.
- **Family Drive keeps its authorization.** `family-drive-authenticated` and its S3 policy stay in `infra/identity.tf`; its trust names the shared identity pool. The shared pool maps tokens from our app client to it (`apps.family-drive.authenticated_role_name` in `aws-shared-infra`) and passes the same principal tags (`email`, `global_access`, `personal`, `trash`). IAM is still the security boundary.
- **The allowlist and access levels move** to SSM `/shared-infra/apps/family-drive/allowed_emails` and `/access`, read by the shared triggers on every sign-in and refresh. Family Drive's claims come from its mapper, `aws-shared-infra/functions/cognito-triggers/src/apps/familyDrive.ts`. Denials still throw exactly `ACCESS_DENIED`.
- **Our callback URLs are set in `aws-shared-infra`** (`apps.family-drive.callback_origins`). A plan warns (`check "app_url_is_a_shared_callback"`) when `app_url` isn't one of them.
- **Budgets are shared.** The foundation's `family-drive-monthly` budget and `budget_alert_email` are gone; `aws-shared-infra` has an account budget and a `family-drive` budget filtered on the `Project` tag (still about $2, ADR 0018).
- Both stacks' AWS providers refuse any account but `160767496912` (`allowed_account_ids`).

## Consequences

- `aws-shared-infra` must be applied before Family Drive's app stack plans. Destroying its root stack gives the pools and client new IDs: re-run Family Drive's deploy afterwards so the role's trust and `config.json` follow.
- **Terraform no longer validates `access` before a deploy** (the old `foundation_inputs.tf` preconditions). A malformed value makes every Family Drive sign-in fail (it never lets anyone in) until it's fixed.
- The Cognito domain is `shared-infra-160767496912` (ADR 0005's rule, now in the shared stack); Google's redirect URI is registered on the shared stack's Google client. Drive import keeps its own client in `/family-drive/google_client_id`.
- The usage line (ADR 0019) is written by the shared pre token generation trigger, in its log group.
- Adding an access flag touches both repositories: the mapper and principal tags in `aws-shared-infra`, the role's policy and the SPA here.
- Everyone signs in once more on the new user pool. Personal folders are keyed by email (ADR 0009), so no files are orphaned.
- The old account can't be deployed from this code: its providers refuse it, and its foundation would lose the Cognito parameters.
