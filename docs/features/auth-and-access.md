# Sign-in, allowlist and access levels

How a family member gets into Family Drive, who is let in, and what each person may do once
inside. This is the technical reference for someone changing this code or infrastructure. For
setting the values on a real deployment, see the [setup guide](../guides/setup-from-scratch.md) (steps 5, 6 and 8) and
[deployment.md](../deployment.md) (Day-to-day, Troubleshooting).

Sign-in is shared with other products ([ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)):
the user pool, its Google provider and hosted domain, the pre sign-up and pre token generation
triggers and the identity pool live in the separate repository `aws-shared-infra` (checked out,
git-ignored, at `aws-shared-infra/`), in the same account `160767496912`. Family Drive keeps its
authorization: the authenticated role and its S3 policy, and the SPA. Paths below that start with
`aws-shared-infra/` are in that repository.

Keep this file in step with the code: change it in the same PR as any change to sign-in, the
allowlist or access levels.

## 1. Purpose and user-facing behaviour

- The landing page (`web/src/pages/Landing.tsx`, #70) says in plain words what Family Drive is,
  that only invited people can sign in ("ask the person who runs it": no name or contact, since the
  page is public), and links to the source on GitHub (new tab, `rel="noopener noreferrer"`; a plain
  link, so the CSP needs no new host). It has one button, **Sign in with Google**. There is no
  username/password, no self sign-up and no request-access form.
- Only Google accounts whose email is on Family Drive's **allowlist** get in. Anyone else comes back to
  "You don't have access to this drive." with a **Sign out** button. Both pages are one card
  with the app's icon (`web/src/pages/AuthCard.tsx`); the playground shows them at
  `?view=landing` and `?view=denied`.
- Once in, the account button (the email's initial) at the right of the top bar opens a menu
  with the person's email and **Sign out**.
- Each person has an **access level**. It is four independent settings:

  | Setting | Values | What the person sees and can do |
  |---|---|---|
  | `global` | `read` / `write` | `read`: browse, preview and download the shared drive (`Global/`). `write`: also upload, create folders, delete (to `Deleted/`), move and import from Google Drive there. |
  | `personal` | `true` / `false` | `true`: Home lists their own private folder `Personal/<email>/`, fully writable by them. |
  | `trash` | `true` / `false` | `true`: Home lists the `Deleted/` folder, where they restore, delete permanently and empty it. |
  | `archive` | `true` / `false` | `true`: Home lists the `Archived/` folder, all of it (files archived from the shared drive and from everyone's personal folder). Where they can write, they also archive, retrieve and unarchive ([ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md)). |

  An allowlisted person with no entry gets `read`, no personal folder, no Deleted folder and no
  Archived folder.
- Removing someone from the allowlist, or changing their access level, takes effect at their
  next token refresh or sign-in: within about 2 hours, or at once if they sign out and in again.
  No deploy is needed: the triggers read SSM every time.

## 2. S3 layout

Sign-in itself stores nothing in S3. Access levels decide which prefixes of the files bucket
`family-drive-files-<account>` a person can reach:

| Prefix | Who can reach it |
|---|---|
| `Global/` | Everyone signed in: list and read. Writers (`global_access` = `write`): also write and delete. |
| `Personal/<email>/` | Only the person whose `email` tag is `<email>`, and only with `personal` = `yes`. |
| `Deleted/Global/`, `Deleted/Personal/<email>/` | Writers of the matching source prefix may put objects (Delete moves files here) but not list or read. |
| `Deleted/` | Only `trash` = `yes`: list, read, delete, every version. |
| `Archived/` (keys `Archived/<original key>`) | Only `archive` = `yes`: list and read all of it. With it, writers (`global_access` = `write` or `personal` = `yes`) retrieve anything; archiving into and unarchiving out of `Archived/Global/` needs `global_access` = `write`, and `Archived/Personal/<email>/` needs `personal` = `yes` and that `email`. |
| Anything else (bucket root, other people's folders) | Nobody, from the app. |

`<email>` is lower case: `personalPrefix()` lower-cases it, and IAM compares it
case-sensitively with the raw claim, which Google sends in lower case
([ADR 0009](../adr/0009-personal-folders-keyed-by-email.md)).

Versioning, lifecycle and storage classes for these prefixes belong to the shared drive,
personal folder and Deleted folder docs.

## 3. Access control

### Where each check happens

| Check | Enforced by | Code |
|---|---|---|
| Only Google, no native sign-up | Shared user pool (`allow_admin_create_user_only`, app client `supported_identity_providers = ["Google"]`) and pre sign-up (`PreSignUp_ExternalProvider` only) | `aws-shared-infra/cognito.tf`, `aws-shared-infra/functions/cognito-triggers/src/preSignUp.ts` |
| Which app: the token's app client → `family-drive` | Both triggers, through SSM `/shared-infra/app-clients` (written by the shared stack) | `aws-shared-infra/functions/cognito-triggers/src/config.ts` |
| Email on Family Drive's allowlist and verified | Pre sign-up (first sign-in to the shared pool) and pre token generation (every sign-in and refresh) | `aws-shared-infra/functions/cognito-triggers/src/allowlist.ts` |
| Access level → claims | Pre token generation, with Family Drive's mapper | `aws-shared-infra/functions/cognito-triggers/src/apps/familyDrive.ts`, `apps/index.ts` |
| Our app client → our role | Shared identity pool role mapping (`aud` = our client ID → `family-drive-authenticated`) | `aws_cognito_identity_pool_roles_attachment.shared` in `aws-shared-infra/identity_pool.tf` (`apps.family-drive.authenticated_role_name`) |
| Claims → session tags | Shared identity pool principal tag mapping | `aws_cognito_identity_pool_provider_principal_tag.shared` in `aws-shared-infra/identity_pool.tf` (`var.principal_tags`) |
| What each tag allows in S3 | IAM policy on the authenticated role | `aws_iam_role_policy.authenticated` in `infra/identity.tf` |
| What the UI shows | SPA reads the same claims | `web/src/access.ts`, `web/src/locationPolicy.ts` |

The **IAM policy is the security boundary**. The browser holds real AWS credentials, so anything
the UI hides could still be sent by hand; IAM refuses it. Whoever can change `aws-shared-infra` or
its SSM values decides who signs in and which tags they carry, so that repository is part of
Family Drive's trust base.

A Google user already in the shared pool (from another product) skips pre sign-up on their first
Family Drive sign-in; pre token generation still checks Family Drive's allowlist, so they get in
only if they are on it.

### ID-token claims and principal tags

The shared pre token generation trigger (`lambda_version = "V1_0"`, which can only change the ID
token) adds four string claims for Family Drive tokens. The shared identity pool passes them,
plus `email`, to STS as session tags (`use_defaults = false`, so nothing else is tagged; one mapping
for the whole pool, the union of every app's tags):

| Claim → tag | Values | Set by |
|---|---|---|
| `email` | the Google email | Google, through the IdP attribute mapping `email = "email"` |
| `global_access` | `read` / `write` | `accessClaims()` in `familyDrive.ts` |
| `personal` | `yes` / `no` | `accessClaims()` (booleans become strings: tag values are strings) |
| `trash` | `yes` / `no` | `accessClaims()` |
| `archive` | `yes` / `no` | `accessClaims()` (ADR 0024) |

A missing or unexpected tag fails every condition that tests it, so the fallback is read-only
`Global/`.

**Adding a flag** touches both repositories, in this order:

1. In `aws-shared-infra`: `FLAGS` in `functions/cognito-triggers/src/apps/familyDrive.ts` (the
   parser) and the claim it becomes in `accessClaims()`, with its test;
2. in `aws-shared-infra`: the claim in `principal_tags` (`variables.tf`), then apply that stack;
3. here: an IAM condition in `infra/identity.tf`;
4. here: `web/src/access.ts` and `web/src/locationPolicy.ts`, plus the policy's table test
   (`web/test/locationPolicy.test.ts`), checked by hand against `infra/identity.tf`.

Nothing validates the new flag's values before a deploy: set the SSM value after the mapper that
accepts it is applied, or every Family Drive sign-in fails.

### The authenticated role's statements

`aws_iam_role_policy.authenticated` (inline policy `drive-access` on `family-drive-authenticated`):

| Sid | Actions | Resource | Condition | Needed for |
|---|---|---|---|---|
| `ListDriveFolder` | `s3:ListBucket` | bucket | `s3:prefix` like `Global/`, `Global/*` | Listing the shared drive (everyone) |
| `ReadDriveObjects` | `s3:GetObject` | `Global/*` | none | Download and preview (everyone) |
| `WriteDriveObjects` | `s3:GetObjectVersion`, `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload`, `s3:ListMultipartUploadParts` | `Global/*` | `aws:PrincipalTag/global_access` = `write` | Upload, create folder, Move, Delete's move to `Deleted/`, Google import, restoring an earlier version |
| `ListDriveVersions` | `s3:ListBucketVersions` | bucket | `s3:prefix` like `Global/`, `Global/*`, and `global_access` = `write` | Listing a shared file's earlier versions (ADR 0020) |
| `ListOwnPersonalFolder` | `s3:ListBucket`, `s3:ListBucketVersions` | bucket | `s3:prefix` like `Personal/${aws:PrincipalTag/email}/`, `…/*`, and `personal` = `yes` | Listing your own folder and its files' versions |
| `ManageOwnPersonalObjects` | `s3:GetObject`, `s3:GetObjectVersion`, `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload`, `s3:ListMultipartUploadParts` | `Personal/${aws:PrincipalTag/email}/*` | `personal` = `yes` | Everything in your own folder, including restoring an earlier version |
| `MoveSharedFilesToDeleted` | `s3:PutObject` | `Deleted/Global/*` | `global_access` = `write` | Delete in `Global/` (copy into `Deleted/`) |
| `MoveOwnPersonalFilesToDeleted` | `s3:PutObject` | `Deleted/Personal/${aws:PrincipalTag/email}/*` | `personal` = `yes` | Delete in your own folder |
| `ListDeletedFolder` | `s3:ListBucket`, `s3:ListBucketVersions` | bucket | `s3:prefix` like `Deleted/`, `Deleted/*`, and `trash` = `yes` | Showing `Deleted/`, finding every version to purge |
| `ManageDeletedObjects` | `s3:GetObject`, `s3:DeleteObject`, `s3:DeleteObjectVersion` | `Deleted/*` | `trash` = `yes` | Restore, Delete permanently, Empty Deleted |
| `ListArchivedFolder` | `s3:ListBucket` | bucket | `s3:prefix` like `Archived/`, `Archived/*`, and `archive` = `yes` | Showing all of `Archived/`, statuses, the folders Retrieve and Unarchive work on |
| `ReadArchivedObjects` | `s3:GetObject` | `Archived/*` | `archive` = `yes` | Status and clash checks (`HeadObject`), download once retrieved, Unarchive's copy source |
| `RetrieveArchivedObjectsAsSharedWriter` | `s3:RestoreObject` | `Archived/*` | `archive` = `yes`, `global_access` = `write` | Retrieve |
| `RetrieveArchivedObjectsAsPersonalOwner` | `s3:RestoreObject` | `Archived/*` | `archive` = `yes`, `personal` = `yes` | Retrieve |
| `ManageArchivedSharedObjects` | `s3:PutObject`, `s3:DeleteObject` | `Archived/Global/*` | `archive` = `yes`, `global_access` = `write` | Archive's copy in, Unarchive's removal |
| `ManageOwnArchivedObjects` | `s3:PutObject`, `s3:DeleteObject` | `Archived/Personal/${aws:PrincipalTag/email}/*` | `archive` = `yes`, `personal` = `yes` | The same in your own part |

`s3:PutObject` also covers `CreateMultipartUpload`, `UploadPart` and `CompleteMultipartUpload`,
and `CopyObject` needs `GetObject` on the source and `PutObject` on the destination (from a
`?versionId=` source, `GetObjectVersion`: how restoring a version works). Nothing grants
`s3:DeleteObjectVersion` outside `Deleted/`: Unarchive's removal leaves a noncurrent version in
`Archived/`, which versioning expires after 30 days. Two statements grant Retrieve because all of
one statement's conditions must hold. In
Terraform, `$${…}` keeps the IAM policy variable literal.

The role's trust policy (`data.aws_iam_policy_document.authenticated_assume`) lets only
`cognito-identity.amazonaws.com` call `sts:AssumeRoleWithWebIdentity` **and `sts:TagSession`**
(without `TagSession` the principal tags would be refused), with `cognito-identity.amazonaws.com:aud`
= the shared identity pool (`data.aws_cognito_identity_pool.shared`) and `amr` containing
`authenticated`. The shared pool has no unauthenticated identities
(`allow_unauthenticated_identities = false`). A token from any other app client gets
`shared-infra-authenticated-no-access` (no permissions), never this role. The role must stay in the
shared pool's account: the enhanced flow Amplify uses won't assume a role in another account.

### What the UI hides versus what IAM enforces

| UI behaviour | Source | IAM rule that actually stops it |
|---|---|---|
| `Global/` gets Storage Browser permissions `["get", "list"]` without `write`, which hides Upload, Create folder, Delete, Copy, Move and Import there | `driveLocation()` / `locationPolicy()` in `web/src/locationPolicy.ts` | `WriteDriveObjects` needs `global_access` = `write` |
| **+ New** left out without a writable location, disabled where the open one isn't writable | `showNew` in `web/src/driveHost/DriveView.tsx` | same |
| Home lists `Personal/<email>/` only with `personal` | `listDriveLocations()` | `ListOwnPersonalFolder`, `ManageOwnPersonalObjects` |
| Home lists `Deleted/` only with `trash` | `listDriveLocations()` | `ListDeletedFolder`, `ManageDeletedObjects` |
| Home lists `Archived/` only with `archive` | `listDriveLocations()` | `ListArchivedFolder`, `ReadArchivedObjects` |
| Archive shown only where the open folder is writable and the person has `archive` | `locationPolicy().archive` (`shownWhere("archive")`) | `ManageArchived*`, plus the write statements on the original place |
| Retrieve shown anywhere in `Archived/` for `archive` holders who write somewhere | `locationPolicy().retrieve` | `RetrieveArchivedObjects*` |
| Unarchive shown where some original place under the open folder is writable; it refuses each file it can't put back | `locationPolicy().unarchive`, `canWriteAt()` | `ManageArchived*`, plus the write statements on the original place |
| No Upload, Create folder, Copy, Move, Edit or Delete in `Archived/` | `locationPolicy()` (kind `archived`: `["get", "list"]`) | display only: Archive needs `PutObject` there |
| Home never lists other people's folders | `listDriveLocations()` (replaces the adapter's `listLocations`) | No statement allows `Personal/<someone else>/` |
| Restore refuses targets the person can't write | `canWriteAt()` in `web/src/locationPolicy.ts` | the `Global/` and personal statements |
| Earlier versions listed and restored only where `restoreVersions` (= `write`) | `locationPolicy().restoreVersions` | `ListDriveVersions`, `ListOwnPersonalFolder`, and `GetObjectVersion` in the write statements |

## 4. Flows

### First sign-in (allowed)

```mermaid
sequenceDiagram
    actor U as Family member
    participant SPA as SPA (Amplify Auth)
    participant C as Cognito managed login<br/>auth.linhwas.dev
    participant G as Google
    participant PSU as Lambda shared-infra-pre-sign-up
    participant PTG as Lambda shared-infra-pre-token-generation
    participant P as SSM /shared-infra/...

    U->>SPA: Sign in with Google
    SPA->>C: signInWithRedirect → /oauth2/authorize?client_id=FAMILY_DRIVE_CLIENT&identity_provider=Google (code + PKCE)
    C->>G: OAuth (openid email profile)
    G-->>C: /oauth2/idpresponse with code
    C->>G: exchange code, read email, email_verified, sub
    Note over C: no user yet → create one
    C->>PSU: PreSignUp_ExternalProvider (clientId)
    PSU->>P: app-clients → family-drive; apps/family-drive/allowed_emails
    PSU-->>C: allowed (on the allowlist, email_verified)
    C->>PTG: TokenGeneration_HostedAuth (clientId)
    PTG->>P: app-clients, allowed_emails, access
    PTG-->>C: allowed + claims global_access, personal, trash, archive
    C-->>SPA: redirect to origin + "/" ?code=…
    SPA->>C: /oauth2/token (code + verifier)
    C-->>SPA: ID, access, refresh tokens (stored in localStorage)
    SPA->>SPA: App: getCurrentUser() ok → currentUser() reads email + access from ID token → Drive
```

A returning user skips pre sign-up: Cognito already has the user, so only pre token generation
runs.

### Sign-in denied

```mermaid
sequenceDiagram
    participant SPA
    participant C as Cognito managed login
    participant L as Pre sign-up or pre token generation

    SPA->>C: /oauth2/authorize (after Google)
    C->>L: trigger
    L-->>C: throw Error("ACCESS_DENIED")
    C-->>SPA: redirect origin + "/" ?error=…&error_description=PreSignUp failed with error ACCESS_DENIED.
    SPA->>SPA: isAccessDeniedRedirect(search) → AccessDenied page
    Note over SPA: Sign out → signOutSafely() → Cognito /logout (or clear local tokens)
```

Cognito wraps the thrown message in `error_description` ("PreSignUp failed with error
ACCESS_DENIED." or "PreTokenGeneration failed with error ACCESS_DENIED."). `authErrors.ts`
matches the substring `ACCESS_DENIED`, so **the shared triggers and `authErrors.ts` must keep that
string identical**.

### Getting AWS credentials and calling S3

```mermaid
sequenceDiagram
    participant SPA as SPA (Amplify / Storage Browser)
    participant CI as Shared Identity Pool
    participant UP as Shared user pool
    participant STS
    participant S3 as S3 family-drive-files-ACCOUNT

    SPA->>CI: GetId (Logins: cognito-idp.ap-southeast-1.amazonaws.com/POOL_ID = ID token)
    CI-->>SPA: identity ID
    SPA->>CI: GetCredentialsForIdentity (same Logins)
    CI->>UP: server_side_token_check: is the token still valid?
    Note over CI: role mapping: aud = Family Drive's client → family-drive-authenticated
    CI->>STS: AssumeRoleWithWebIdentity family-drive-authenticated<br/>+ TagSession email, global_access, personal, trash, archive
    STS-->>CI: credentials (1 h)
    CI-->>SPA: credentials
    SPA->>S3: ListObjectsV2 / GetObject / PutObject … (SigV4)
    S3-->>SPA: result, or AccessDenied if the tags don't match a statement
```

Amplify (`fetchAuthSession`) caches the credentials and repeats this when they expire.

### Token refresh and removal from the allowlist

```mermaid
sequenceDiagram
    participant SPA as SPA (Amplify)
    participant UP as Shared user pool
    participant PTG as Pre token generation
    participant CI as Shared Identity Pool

    Note over SPA: ID token expires (60 min)
    SPA->>UP: InitiateAuth REFRESH_TOKEN_AUTH
    UP->>PTG: TokenGeneration_RefreshTokens
    alt still allowlisted
        PTG-->>UP: claims from the current SSM access value
        UP-->>SPA: new ID token (new access level)
        SPA->>CI: new credentials with the new tags
    else removed
        PTG-->>UP: throw ACCESS_DENIED
        UP-->>SPA: NotAuthorizedException
        Note over SPA: S3 calls fail once the current credentials expire;<br/>signing in again lands on the access-denied page
    end
```

So the worst case after a change is: up to 60 minutes until the ID token expires, then up to
60 more minutes on credentials already issued. **About 2 hours.** Signing out and in applies a
new access level at once. Deleting the user in the shared user pool stops refresh at once and makes
`server_side_token_check` refuse the old ID token, but credentials already issued still last
up to an hour. That also signs them out of every other product on the pool.

## 5. Code map

| Area | Files | Tests |
|---|---|---|
| Allowlist rules | `aws-shared-infra/functions/cognito-triggers/src/allowlist.ts` | `aws-shared-infra/functions/cognito-triggers/test/allowlist.test.ts` |
| App client → app, reading SSM | `aws-shared-infra/functions/cognito-triggers/src/config.ts`, `ssm.ts` | `aws-shared-infra/functions/cognito-triggers/test/config.test.ts` |
| Family Drive's access parsing and claims (the mapper) | `aws-shared-infra/functions/cognito-triggers/src/apps/familyDrive.ts`, `apps/index.ts` | `aws-shared-infra/functions/cognito-triggers/test/familyDrive.test.ts` |
| Trigger handlers | `aws-shared-infra/functions/cognito-triggers/src/preSignUp.ts`, `preTokenGeneration.ts` | `aws-shared-infra/functions/cognito-triggers/test/handlers.test.ts` |
| Shared user pool, Google IdP, domain, app clients; triggers; identity pool, tag and role mapping | `aws-shared-infra/cognito.tf`, `triggers.tf`, `identity_pool.tf`, `variables.tf` (`apps`, `principal_tags`) | `terraform validate` there |
| Finding the shared sign-in, callback URL check | `infra/shared_signin.tf` | `terraform plan` |
| Authenticated role and its S3 policy | `infra/identity.tf` | |
| Foundation inputs (Drive import client, custom domain) | `infra/foundation_inputs.tf` | `terraform plan` stops on bad custom domain values |
| Config into the SPA | `web/src/configKeys.json` (manifest), `infra/outputs.tf`, `scripts/write-config.sh`, `web/src/config.ts` (`loadConfig`, `parseConfig`, `toAmplifyOutputs`) | `web/test/config.test.ts`, `writeConfig.test.ts`, `configContract.test.ts` |
| App start, routing to landing/denied/drive | `web/src/App.tsx`, `web/src/pages/Landing.tsx`, `AccessDenied.tsx` | |
| Sign-out, email from the ID token | `web/src/session.ts` | `web/test/session.test.ts` |
| Access-denied redirect | `web/src/authErrors.ts` | `web/test/authErrors.test.ts` |
| Access claims in the SPA | `web/src/access.ts` | `web/test/access.test.ts` |
| Locations and capabilities per access level (the Location policy) | `web/src/locationPolicy.ts` (`locationPolicy`, `shownWhere`, `hiddenHere`, `canWriteAt`, `driveLocation`, `listDriveLocations`) | `web/test/locationPolicy.test.ts` |
| Pipeline | `ci/apply-app.sh`, `ci/iam/app-pipeline-policy.json`, `ci/iam/app-pipeline-identity-policy.json` | |

`currentUser()` reads the email from the ID token rather than calling `fetchUserAttributes()`:
that would call Cognito `GetUser`, which needs the `aws.cognito.signin.user.admin` scope, and
granting it would also let people change their own email attribute.

## 6. Configuration

### SSM parameters (aws-shared-infra foundation)

Created by `aws-shared-infra/foundation/ssm.tf` with `CHANGE_ME` and set by hand
([setup guide step 6](../guides/setup-from-scratch.md#step-6-set-the-settings-in-ssm)):

| Parameter | Type | Used for |
|---|---|---|
| `/shared-infra/apps/family-drive/allowed_emails` | comma-separated | Family Drive's allowlist |
| `/shared-infra/apps/family-drive/access` | **String** (JSON has commas) | Access levels, e.g. `{"a@x.com": {"global": "write", "personal": true, "trash": true, "archive": true}}` |
| `/shared-infra/google_client_id`, `/shared-infra/google_client_secret` | String / SecureString | The shared user pool's Google IdP (one client for every product) |
| `/shared-infra/app-clients` | JSON, written by the shared root stack | App client ID → app name, so the triggers know which app's lists to read |

How they reach a token:

1. The triggers have only `PARAM_PREFIX=/shared-infra` in their environment and read SSM
   (`ssm:GetParameters`) on **every** invocation, so a change applies at the next sign-in or
   refresh with no deploy.
2. The allowlist is trimmed, lower-cased and de-duplicated; an empty list denies everyone.
3. The access value is read as written. `parseAccess()` in `familyDrive.ts` is the only normaliser:
   it lower-cases emails, fills missing flags with `false`, and **throws** on bad JSON, a non-object,
   an entry without `global` = `read`/`write`, an unknown key, a non-boolean flag, or an email listed
   twice in different case. So nobody gets a Family Drive token rather than someone getting the wrong
   one.

**Nothing checks the access value before it is used** (the old Terraform preconditions are gone,
ADR 0023). A malformed value makes every Family Drive sign-in and refresh fail until it's fixed.
Check it with `jq` before you write it ([deployment.md](../deployment.md#day-to-day)).

Family Drive's own foundation still keeps `/family-drive/google_client_id` (with `google_api_key`
and `google_project_number`), for the Google Drive import only: it isn't the sign-in client and its
`CHANGE_ME` doesn't block a deploy ([google-import.md](google-import.md)).

### `config.json` keys (from Terraform outputs via `scripts/write-config.sh`)

Listed once, with the Terraform output each comes from, in `web/src/configKeys.json`; every key
is required. The sign-in ones are `region`, `userPoolId`, `userPoolClientId`, `cognitoDomain`,
`identityPoolId`; the outputs come from the data sources in `infra/shared_signin.tf` (the shared pool,
the app client named `family-drive`, the shared identity pool), so their names didn't change.
`toAmplifyOutputs()` turns them into Amplify's `auth` block with `identity_providers: ["GOOGLE"]`,
scopes `openid email profile`, `response_type: "code"` and redirect URIs `origin + "/"`.

### Callback URLs

The app client's callback and logout URLs are `<origin>/` for each origin in
`apps.family-drive.callback_origins` in `aws-shared-infra/variables.tf`. Add the app's address there
(the custom domain, or the CloudFront address while testing; `http://localhost:5173` while developing
locally) and apply that stack. Every Family Drive plan warns (`check "app_url_is_a_shared_callback"`)
when `app_url` isn't listed: sign-in at that address fails with `redirect_mismatch` until it is.

### Terraform variables

`project` (`family-drive`, also the shared app client's name), `account_id` (`160767496912`; the
provider refuses any other), `region` (`ap-southeast-1`), `shared_project` (`shared-infra`, the name of
the shared user pool and identity pool), `dev_origin` (empty by default; when set, e.g.
`http://localhost:5173` in `infra/terraform.tfvars` for local development, it is added to the files
bucket's CORS. Signing in from it also needs it in the shared `callback_origins`. Production leaves it
empty, #57).

### Google Cloud

The shared stack's Google OAuth client must list
`https://auth.linhwas.dev/oauth2/idpresponse` as an authorised redirect URI
([setup guide step 8](../guides/setup-from-scratch.md#step-8-finish-google-sign-in)). Family Drive signs
in at the shared pool's custom domain `auth.linhwas.dev` (`infra/shared_signin.tf` reads it from the user
pool); its name doesn't change when the shared stack is rebuilt, so this URI survives it
([ADR 0005](../adr/0005-fixed-cognito-domain.md)). The pool's prefix domain `shared-infra-<account>` still
exists for products that haven't moved. While the consent screen is in Testing, each
person must also be a Google **test user**. The Drive import uses Family Drive's own client
(`/family-drive/google_client_id`).

## AWS

### Services and resources (all `ap-southeast-1`, account `160767496912`)

| Resource | Name | Where |
|---|---|---|
| Cognito user pool | `shared-infra` | `aws-shared-infra/cognito.tf` (root stack, disposable) |
| Managed login domain | `auth.linhwas.dev` (custom; its certificate and DNS record too), plus the prefix `shared-infra-<account>` | `aws-shared-infra/custom_domain.tf`, `cognito.tf` |
| Google IdP | `Google` | same |
| App client (public, no secret) | `family-drive` | same (`var.apps`) |
| Pre sign-up and pre token generation Lambdas | `shared-infra-pre-sign-up`, `shared-infra-pre-token-generation` (+ roles, log groups, permissions) | `aws-shared-infra/triggers.tf` |
| Identity pool, principal tag mapping, role mapping | `shared-infra` | `aws-shared-infra/identity_pool.tf` |
| SSM parameters | `/shared-infra/apps/family-drive/{allowed_emails,access}`, `/shared-infra/google_client_{id,secret}` | `aws-shared-infra/foundation/ssm.tf` (retained) |
| Authenticated role | `family-drive-authenticated`, inline policy `drive-access` (`aws_iam_role.authenticated`, `aws_iam_role_policy.authenticated`) | `infra/identity.tf` |
| Lookups of the shared pool, client and identity pool | `data.aws_cognito_user_pool.shared`, `data.aws_cognito_user_pool_client.app`, `data.aws_cognito_identity_pool.shared` | `infra/shared_signin.tf` |
| Permissions boundary on the authenticated role (#53) | managed policy `family-drive-boundary`: S3 on the files bucket's `Global/`, `Personal/`, `Deleted/` and `Archived/` only, including `s3:RestoreObject` | `infra/foundation/boundary.tf` (retained); the role sets `permissions_boundary = local.permissions_boundary` |

Family Drive's app stack is disposable ([ADR 0004](../adr/0004-retained-foundation-and-disposable-app-stack.md)),
and recreating it no longer touches sign-in. Destroying `aws-shared-infra`'s root stack creates a new
user pool (everyone signs in again, as new Cognito users), app client and identity pool (new identity
IDs): re-run Family Drive's deploy so the role's trust and `config.json` follow. Personal folders are
keyed by email, so no files are orphaned.

### API calls

| Caller | Operation | Issued by |
|---|---|---|
| Browser | Cognito managed login `/oauth2/authorize`, `/oauth2/token`, `/logout` | Amplify `signInWithRedirect`, its redirect handler, `signOut` |
| Browser | `cognito-idp:InitiateAuth` (`REFRESH_TOKEN_AUTH`) | Amplify token refresh inside `fetchAuthSession` |
| Browser | `cognito-identity:GetId`, `GetCredentialsForIdentity` | Amplify `fetchAuthSession` |
| Cognito Identity | `sts:AssumeRoleWithWebIdentity` + `sts:TagSession` | AWS, on the browser's behalf |
| Shared user pool | `lambda:InvokeFunction` on both triggers | AWS |
| Shared triggers | `ssm:GetParameters` on `/shared-infra/app-clients` and `/shared-infra/apps/*`; CloudWatch Logs | the handlers |
| Family Drive app pipeline | `ssm:GetParameter(s)` on `/family-drive/*`; read-only Cognito and Cognito Identity calls to find the shared pool, client and identity pool; IAM calls to manage the authenticated role | Terraform in `ci/apply-app.sh` |

### IAM for the pipeline

Statements in `ci/iam/app-pipeline-policy.json` and `ci/iam/app-pipeline-identity-policy.json` this
feature needs: `ReadFoundationParams`; `SharedSignInRead` (`cognito-idp:ListUserPools`,
`cognito-identity:ListIdentityPools`), `SharedUserPoolRead` (`DescribeUserPool`,
`ListUserPoolClients`, `DescribeUserPoolClient` and other reads) and `SharedIdentityPoolRead`
(`DescribeIdentityPool`): read-only, the pipeline can't change the shared sign-in; `AppRoles`,
`AppRolesOnlyWithBoundary` (`CreateRole`, `PutRolePolicy`, `PutRolePermissionsBoundary` only when
the role has the `family-drive-boundary` boundary, #53), `AppRolesTrust` (`UpdateAssumeRolePolicy`
on the role by name: IAM has no boundary condition for it), plus three `Deny` statements: never
remove a boundary, never set another one, never edit `family-drive-boundary`. The foundation
pipeline's `AppRoleBoundary` creates the boundary.

A new S3 permission for the role works only if the boundary allows it too: widen
`infra/foundation/boundary.tf` first (foundation pipeline), then the role in `infra/`.

### Service configuration as deployed

Set in `aws-shared-infra`, the same as when Family Drive owned them:

- **User pool:** `username_attributes = ["email"]`, `allow_admin_create_user_only = true`.
  Google IdP scopes `openid email profile`, mapping `email`, `email_verified`, `username = sub`.
- **App client `family-drive`:** no secret, `code` flow only, scopes `openid email profile`, Google
  only, `explicit_auth_flows = ["ALLOW_REFRESH_TOKEN_AUTH"]`. Callback and logout URLs `<origin>/`
  for each of `apps.family-drive.callback_origins`, matching `toAmplifyOutputs()`. `read_attributes`
  is `email` and `email_verified` (what the ID token needs) and `write_attributes` just `email` (#58):
  Cognito refuses `email_verified` as a write attribute and sets it from the Google mapping anyway.
- **Token lifetimes:** ID and access 60 minutes, refresh 30 days.
- **Triggers:** pre sign-up; pre token generation with `lambda_version = "V1_0"`.
- **Lambdas:** `nodejs22.x`, handlers `preSignUp.handler` / `preTokenGeneration.handler`, 5 s
  timeout, environment `PARAM_PREFIX` only. Logs: pre sign-up kept 14 days, pre token generation
  90 days.
- **Identity pool:** authenticated identities only, one provider per app client with
  `server_side_token_check = true`; principal tags `email`, `global_access`, `personal`, `trash`, `archive` with
  `use_defaults = false`; role mapping by `aud` with `ambiguous_role_resolution = "Deny"`, default
  role `shared-infra-authenticated-no-access`.
- **Authenticated role (here):** `max_session_duration = 3600`.

### Limits and quotas

- **SSM reads on every trigger run:** standard parameters, free, well within the API limits for a
  family. A value up to 4 KB (standard parameter) holds a few dozen people's access levels.
- **Cognito trigger timeout: 5 s**, retried up to 3 times. Each run makes two small SSM calls.
- **Session tags:** values up to 256 characters, letters, digits, spaces and `_.:/=+-@` only.
  Ordinary emails fit; an email with other characters would make the credential exchange fail.
- **Credentials:** `GetCredentialsForIdentity` returns credentials for 1 hour.
- **Pre token generation V1_0** can add claims to the ID token only. That's enough: the Identity
  Pool uses the ID token.

### Observability

| Where | What you see |
|---|---|
| CloudWatch Logs `/aws/lambda/shared-infra-pre-sign-up` and `/aws/lambda/shared-infra-pre-token-generation` | A thrown `ACCESS_DENIED` for each refusal; "access levels are not valid JSON" and other parser errors when Family Drive's `access` value is broken |
| CloudWatch Logs `/aws/lambda/shared-infra-pre-token-generation` | One usage line per allowed token issue: `{"event":"token","app":"family-drive","email":"…","source":"…"}` (ADR 0019). No line for a denied sign-in; never a token, claim value or file name. Counted with the query in [deployment.md](../deployment.md#day-to-day) |
| Redirect URL in the browser | `error_description=…ACCESS_DENIED.` → access-denied page; any other `error_description` (e.g. Google's `redirect_uri_mismatch`, Cognito's `redirect_mismatch`) is a setup problem |
| CloudTrail | `GetId`, `GetCredentialsForIdentity` (Cognito Identity), `AssumeRoleWithWebIdentity` (STS) with the session tags |
| S3 responses | `AccessDenied` when the session tags don't allow a request |

### Cost

Effectively zero for a family: Cognito user pools are free up to 10,000 monthly active users
on the Lite tier, the Identity Pool and STS are free, the triggers run once per sign-in and
once per hourly refresh (well inside Lambda's free tier), and standard SSM parameters are free.
These costs are tagged `Project = shared-infra`, not `family-drive`.

### Inspect and operate

What's in SSM (the triggers read it live, so this is what the next token gets):

```bash
aws ssm get-parameter --region ap-southeast-1 --name /shared-infra/apps/family-drive/allowed_emails --query Parameter.Value
```

```bash
aws ssm get-parameter --region ap-southeast-1 --name /shared-infra/apps/family-drive/access --query Parameter.Value --output text | jq .
```

Find and delete a person's Cognito user (cuts off refresh at once, in every product on the pool):

```bash
aws cognito-idp list-users --region ap-southeast-1 --user-pool-id <pool id> --filter 'email = "someone@gmail.com"'
```

```bash
aws cognito-idp admin-delete-user --region ap-southeast-1 --user-pool-id <pool id> --username <Username from list-users>
```

Check the principal tag mapping and the role mapping:

```bash
aws cognito-identity get-principal-tag-attribute-map --region ap-southeast-1 --identity-pool-id <identity pool id> --identity-provider-name cognito-idp.ap-southeast-1.amazonaws.com/<pool id>
```

```bash
aws cognito-identity get-identity-pool-roles --region ap-southeast-1 --identity-pool-id <identity pool id>
```

Check what a tag combination allows without signing in (IAM policy simulator):

```bash
aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::<account>:role/family-drive-authenticated --action-names s3:PutObject --resource-arns arn:aws:s3:::family-drive-files-<account>/Global/test.txt --context-entries ContextKeyName=aws:PrincipalTag/global_access,ContextKeyValues=read,ContextKeyType=string
```

The pool and identity pool IDs are the `user_pool_id` and `identity_pool_id` outputs of
`infra/` (or of `aws-shared-infra`). Console: Cognito → User pools → `shared-infra` (users, app
client `family-drive`, Extensions → Lambda triggers); Cognito → Identity pools → `shared-infra` →
User access (role mapping, attributes for access control); IAM → Roles → `family-drive-authenticated`.

## 7. Limits and failure modes

| Situation | What happens | Message |
|---|---|---|
| Email not on the allowlist, or Google says it isn't verified | Pre sign-up or pre token generation throws | "You don't have access to this drive." |
| Removed from the allowlist while signed in | Next refresh fails; current credentials work up to an hour more | S3 calls fail; signing in again shows the access-denied page |
| `/shared-infra/apps/family-drive/access` malformed | Pre token generation throws a parser error: nobody can sign in to or refresh Family Drive until it's fixed. Nothing checks it before | Generic Cognito error on the landing redirect, not the access-denied page |
| `access` is `{}` or misses people | They get read-only `Global/` | No Upload/Delete in `Global/`, no personal folder |
| `aws-shared-infra` not applied, or no app client named `family-drive` | Family Drive's plan stops before any change | Terraform error from `infra/shared_signin.tf` ([deployment.md Troubleshooting](../deployment.md#troubleshooting)) |
| `app_url` not in `apps.family-drive.callback_origins` | The plan warns and deploys; sign-in at that address fails | Cognito `redirect_mismatch` |
| Shared root stack recreated, Family Drive not re-deployed | `config.json` and the role's trust name the old pool and identity pool | Sign-in or credential errors until the deploy runs |
| `authenticated_role_name` not set for `family-drive` in `aws-shared-infra` | Users get the no-access default role | AccessDenied on every S3 call |
| Email claim with capitals | Personal folder prefix (lower-cased) doesn't match the tag | AccessDenied in your own folder |
| Principal tag mapping missing a Family Drive tag (`principal_tags` in `aws-shared-infra`) | That tag is missing: read-only, no personal folder | AccessDenied |
| Cognito redirect URI not registered with Google | Google refuses before Cognito | Google `redirect_uri_mismatch` |
| Sign-out fails (e.g. offline) | `signOutSafely()` deletes Amplify's `localStorage` keys and reloads `/` | Landing page |
| `config.json` missing or incomplete | App can't configure Amplify | "Something went wrong: config.json is missing …" |

## 8. Testing

- **Unit tests here:** `npm test --prefix web` (`access`, `authErrors`, `session`, `config`,
  `locationPolicy`).
- **Unit tests in `aws-shared-infra`:** `npm --prefix functions/cognito-triggers test` (allowlist
  parsing, the app-client lookup, Family Drive's access parsing and claims, the usage line on allow
  and its absence on deny, both handlers including refresh denial and a malformed access value).
- **Terraform:** `terraform -chdir=infra validate` (offline); `terraform plan` runs the shared sign-in
  lookups and the callback URL check against the real account.
- **Playground:** `/playground.html?view=drive&access=read` (also `read%2Bpersonal`, `write`,
  `write%2Bpersonal%2Btrash`, `write%2Bpersonal%2Btrash%2Barchive`) shows the drive at each access level with mock data. It skips
  sign-in, so it only checks what the UI hides.
- **Manual:** the sign-in, access-level, personal-folder and allowlist-removal items in
  [deployment.md's end-to-end checklist](../deployment.md#end-to-end-test-checklist). Check IAM
  directly (browser console calls or the policy simulator), not just the hidden buttons.

## 9. Decisions and history

- [ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md): no backend; the browser talks to S3 with Identity Pool credentials.
- [ADR 0003](../adr/0003-allowlist-in-cognito-triggers.md): the allowlist is enforced by Cognito triggers.
- [ADR 0004](../adr/0004-retained-foundation-and-disposable-app-stack.md): retained foundation and disposable app stack.
- [ADR 0005](../adr/0005-fixed-cognito-domain.md): the fixed Cognito domain.
- [ADR 0009](../adr/0009-personal-folders-keyed-by-email.md): personal folders keyed by the `email` principal tag.
- [ADR 0010](../adr/0010-per-person-access-levels-in-ssm.md): per-person access levels in SSM, enforced by session tags.
- [ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md): the `trash` flag and the `Deleted/` statements.
- [ADR 0019](../adr/0019-usage-line-in-the-token-trigger.md): one usage line per token issue, kept 90 days.
- [ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md): the Archived folder in Deep Archive and its statements.
- [ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md): one Archived folder behind the `archive` flag.
- [ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md): sign-in moves to `aws-shared-infra`, in account `160767496912`.
- Tickets: #14 (personal folders), #15 (access levels), #24 (Deleted folder), #26 (this doc), #99 (usage line), #190 and #193 (shared sign-in), #208 (the `archive` flag).
