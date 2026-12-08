# Sign-in uses the shared user pool's custom domain, auth.linhwas.dev

Supersedes [0005](0005-fixed-cognito-domain.md). Amends [0023](0023-sign-in-moves-to-aws-shared-infra.md). Issue #198.

ADR 0005 fixed the Cognito domain as an `amazoncognito.com` prefix built from the account ID, so Google's
redirect URI survived rebuilds. ADR 0023 moved that domain to `aws-shared-infra`, as
`shared-infra-160767496912`. The address still named AWS and the account, and it changes whenever the
account does. The app itself now has its own name, `drive.linhwas.dev` (ADR 0014).

## Decision

- **Family Drive signs in at `auth.linhwas.dev`.** `aws-shared-infra` owns it (`custom_domain.tf`,
  variable `auth_domain`): the Cognito custom domain, its ACM certificate in us-east-1 and its Route 53
  record in the `linhwas.dev` zone.
- **`infra/` reads the domain from the user pool.** `infra/shared_signin.tf` sets `cognito_domain` from the
  shared pool's `custom_domain`, not its prefix domain. `config.json` and the CSP (`infra/web.tf`) both take
  it from there.
- **A plan stops without it.** A precondition on `data.aws_cognito_user_pool_client.app` fails when the
  shared pool has no custom domain, and says to apply `aws-shared-infra` first.
- The prefix domain `shared-infra-<account>` stays in `aws-shared-infra` for products that haven't moved.

## Why

- The name doesn't depend on the account or on Cognito's naming, so it survives a rebuild of either stack
  and a move to another account. This is the property ADR 0005 wanted, without the account ID in it.
- People see the family's own domain on the sign-in page, next to `drive.linhwas.dev`.

## Consequences

- Google's shared OAuth client must list `https://auth.linhwas.dev/oauth2/idpresponse` as a redirect URI.
  While any product still uses the prefix domain, it lists both.
- `aws-shared-infra` must be applied with `custom_domain.tf` before Family Drive's app stack plans.
- Cognito refuses a custom domain unless its parent, `linhwas.dev`, resolves to an A record. That record
  isn't managed in `aws-shared-infra`.
- Changing the sign-in domain is now a change in `aws-shared-infra`, followed by a Family Drive deploy so
  `config.json` and the CSP follow.
