# System design

How Family Drive works, for someone changing its code or infrastructure. It sits below the
architecture documents ([architecture-definition.md](architecture-definition.md)) and above the
per-feature docs in [`docs/features/`](../features/), which hold each feature's own flows, IAM
statements and failure messages. This document keeps what cuts across features: the components,
the request path, trust boundaries, data and configuration, and deployment. Decisions are in
[`docs/adr/`](../adr/); conventions for working in the code are in [CLAUDE.md](../../CLAUDE.md).

## 1. Components

```mermaid
flowchart LR
    subgraph Browser["Family member's browser"]
        SPA["React SPA<br/>Storage Browser + our features"]
        SW["download-sw.js<br/>(Storage Browser's worker)"]
    end

    subgraph App["App stack: infra/ (disposable)"]
        CF["CloudFront<br/>family-drive web app"]
        WB[("S3 family-drive-web-ACCOUNT<br/>built SPA")]
        ROLE["IAM role family-drive-authenticated"]
    end

    subgraph Shared["aws-shared-infra (other repository, same account)"]
        UP["Cognito user pool shared-infra<br/>managed login, Google IdP,<br/>app client family-drive"]
        PSU["Lambda pre sign-up"]
        PTG["Lambda pre token generation"]
        IP["Identity Pool shared-infra<br/>principal tags, role per app client"]
        SSSM["SSM /shared-infra/apps/family-drive/*<br/>allowlist, access levels"]
    end

    subgraph Foundation["Foundation stack: infra/foundation/ (retained)"]
        FB[("S3 family-drive-files-ACCOUNT<br/>Global/ Personal/ Archived/ Deleted/")]
        SB[("S3 family-drive-tfstate-ACCOUNT")]
        SSM["SSM /family-drive/*"]
    end

    subgraph Google["Google"]
        GID["Google sign-in (OAuth)"]
        GAPI["Drive API, Picker, GIS"]
    end

    subgraph CI["AWS CodePipeline"]
        FP["Foundation pipeline<br/>bootstrap.sh"]
        AP["App pipeline<br/>ci/apply-app.sh"]
        DP["Destroy pipeline<br/>ci/destroy-app.sh (manual)"]
    end

    SPA -->|"HTTPS: index.html, assets, config.json"| CF --> WB
    SPA -->|"OAuth code + PKCE"| UP
    UP --> GID
    UP --> PSU
    UP --> PTG
    PSU -->|"reads"| SSSM
    PTG -->|"reads"| SSSM
    SPA -->|"GetId, GetCredentialsForIdentity"| IP --> ROLE
    SPA -->|"SigV4 S3 calls"| FB
    SW -->|"presigned GET"| FB
    SPA -->|"Google import only"| GAPI
    FP --> FB
    FP --> SSM
    FP --> SB
    AP --> App
    AP -->|"reads"| SSM
    AP -->|"finds by name"| Shared
    AP --> SB
    DP --> App
```

There is **no API layer and no database** ([ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md)):
the browser talks to Cognito, the Identity Pool, S3 and Google directly, and S3 is the only source
of truth.

Sign-in is shared with other products ([ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)):
the user pool, its Google provider and domain, the trigger Lambdas, the identity pool, the GitHub
OIDC provider and the cost budgets belong to the separate repository `aws-shared-infra`, in the same
account (`160767496912`). Family Drive only finds them by name and keeps its own authenticated role.

### Component catalogue

| Component | Implemented in | Stack | Detail |
|---|---|---|---|
| SPA shell: config, Amplify setup, routing to landing / access denied / drive | `web/src/main.tsx`, `App.tsx`, `config.ts`, `pages/Landing.tsx`, `pages/AccessDenied.tsx` | web | [auth-and-access.md](../features/auth-and-access.md) |
| Sign-out, email and access from the ID token | `web/src/session.ts`, `access.ts`, `authErrors.ts` | web | [auth-and-access.md](../features/auth-and-access.md) |
| Drive screen, Storage Browser setup, top bar, sidebar, **+ New**, drive host and features | `web/src/pages/Drive.tsx`, `web/src/driveHost/`, `web/src/features.ts` | web | [drive-ui.md](../features/drive-ui.md) |
| File list, look and layout | `web/src/fileList/`, `web/src/theme/`, `web/src/styles.css`, `web/src/pages/AuthCard.tsx` | web | [drive-ui.md](../features/drive-ui.md) |
| Drive storage (every S3 call our features make) | `web/src/storage/` | web | [drive-ui.md](../features/drive-ui.md#drive-storage-39) |
| Location policy: kinds, capabilities and Storage Browser permissions per location (the open folder, inside `Archived/`); Home (Global, own folder, Archived, Deleted); what each action needs (`shownWhere`, checked by the ⋮ menu); Restore's write check | `web/src/locationPolicy.ts` (`locationPolicy`, `shownWhere`, `hiddenHere`, `canWriteAt`, `driveLocation`, `listDriveLocations`) | web | [personal-folders.md](../features/personal-folders.md) |
| Pager with folder totals | `web/src/pagination/` | web | [global-drive.md](../features/global-drive.md) |
| Move | `web/src/move/` | web | [global-drive.md](../features/global-drive.md) |
| Delete → `Deleted/`, Restore, Delete permanently, Empty | `web/src/trash/` | web | [deleted-folder.md](../features/deleted-folder.md) |
| Archive → `Archived/` (Deep Archive), Retrieve, Unarchive, status per file | `web/src/archive/` | web | [archived-folder.md](../features/archived-folder.md) |
| Edit `.txt` files | `web/src/edit/` | web | [global-drive.md](../features/global-drive.md) |
| File preview | `web/src/preview/` | web | [file-preview.md](../features/file-preview.md) |
| Import from Google Drive | `web/src/googleImport/` | web | [google-import.md](../features/google-import.md) |
| Dev playground (mock S3/Google, not deployed) | `web/playground.html`, `web/src/playground/` | web | each feature doc's Testing section |
| PWA manifest and icons | `web/public/manifest.webmanifest`, `web/public/icons/`, `web/index.html` | web | [ADR 0007](../adr/0007-pwa-without-offline-cache.md) |
| Shared sign-in: user pool, Google IdP, domain, app client `family-drive`, allowlist triggers, identity pool, tag mapping | `aws-shared-infra/` (`cognito.tf`, `triggers.tf`, `identity_pool.tf`); Family Drive's access mapper `functions/cognito-triggers/src/apps/familyDrive.ts` | aws-shared-infra | [auth-and-access.md](../features/auth-and-access.md) |
| Shared sign-in lookups, callback URL check | `infra/shared_signin.tf` | `infra/` | [auth-and-access.md](../features/auth-and-access.md) |
| Authenticated role and its S3 policy | `infra/identity.tf` | `infra/` | [auth-and-access.md](../features/auth-and-access.md) |
| CloudFront, OAC, web bucket | `infra/web.tf` | `infra/` | [global-drive.md](../features/global-drive.md) |
| Files bucket CORS | `infra/storage.tf` | `infra/` | [global-drive.md](../features/global-drive.md) |
| Foundation lookups and input validation | `infra/foundation_inputs.tf` | `infra/` | §4 below |
| Files bucket, lifecycle, TLS-only policies | `infra/foundation/files.tf`, `tls.tf` | foundation | [storage-and-retention.md](../features/storage-and-retention.md) |
| State bucket | `infra/foundation/state.tf` | foundation | [storage-and-retention.md](../features/storage-and-retention.md) |
| SSM parameters | `infra/foundation/ssm.tf` | foundation | §4 below |
| Monthly cost budgets and email alerts (account, and `family-drive` on the `Project` tag) | `aws-shared-infra/foundation/budget.tf` | aws-shared-infra | [deployment.md](../deployment.md#day-to-day) |
| Config into the SPA | `scripts/write-config.sh` | scripts | §4 below |
| Build and upload of the SPA | `scripts/deploy.sh` | scripts | §5 below |
| Pipelines | `ci/apply-app.sh`, `ci/app-env.sh`, `ci/tf-init.sh`, `ci/destroy-app.sh`, `infra/foundation/bootstrap.sh` | CI | §5 below |
| Pipeline permissions | `ci/iam/app-pipeline-policy.json`, `ci/iam/app-pipeline-identity-policy.json` (managed, applied by `ci/iam/attach-app-policies.sh`), `ci/iam/foundation-pipeline-policy.json` (inline) | CI | §5 below |

## 2. Request path

From opening the site to the first file listing:

```mermaid
sequenceDiagram
    actor U as Family member
    participant CF as CloudFront
    participant SPA
    participant C as Cognito managed login (shared)
    participant G as Google
    participant L as Trigger Lambdas (shared)
    participant IP as Identity Pool (shared) / STS
    participant S3 as Files bucket

    U->>CF: GET /
    CF-->>SPA: index.html, hashed assets (immutable), config.json (no-cache)
    SPA->>SPA: loadConfig(), Amplify.configure(toAmplifyOutputs(config))
    alt not signed in
        SPA-->>U: Landing: Sign in with Google
        U->>C: signInWithRedirect: /oauth2/authorize (code + PKCE)
        C->>G: OAuth
        G-->>C: identity (email, email_verified)
        C->>L: pre sign-up (first time), pre token generation (every time)
        alt not allowlisted
            L-->>C: ACCESS_DENIED
            C-->>SPA: redirect ?error_description=…ACCESS_DENIED → access-denied page
        else allowed
            L-->>C: claims global_access, personal, trash
            C-->>SPA: redirect ?code → tokens (localStorage)
        end
    end
    SPA->>SPA: currentUser(): email + access from the ID token
    SPA->>IP: GetId, GetCredentialsForIdentity (ID token)
    IP-->>SPA: 1-hour credentials, session tags email/global_access/personal/trash
    SPA->>S3: ListObjectsV2 Prefix=Global/ (SigV4)
    S3-->>SPA: rows, allowed by IAM on prefix and tags
```

### Where every flow's diagram lives

| Flow | Diagram |
|---|---|
| Sign-in and allowlist check, denial, `ACCESS_DENIED` handling | [auth-and-access.md §4](../features/auth-and-access.md#4-flows) |
| Credential exchange | [auth-and-access.md: Getting AWS credentials](../features/auth-and-access.md#getting-aws-credentials-and-calling-s3) |
| Token refresh and allowlist removal | [auth-and-access.md: Token refresh](../features/auth-and-access.md#token-refresh-and-removal-from-the-allowlist) |
| List and folder count, upload, download, Copy, Move, Edit | [global-drive.md §4](../features/global-drive.md#4-flows) |
| Preview, including the PDF fetch | [file-preview.md §4](../features/file-preview.md#4-flows) |
| Personal folder access and denial | [personal-folders.md §4](../features/personal-folders.md#4-flows) |
| Delete, Restore, Delete permanently, Empty, auto-empty | [deleted-folder.md §4](../features/deleted-folder.md#4-flows) |
| Archive, Retrieve, Unarchive | [archived-folder.md §4](../features/archived-folder.md#4-flows) |
| Google Drive import (choose, copy, cancel) | [google-import.md §4](../features/google-import.md#4-flows) |
| Changing storage rules, recovering a version | [storage-and-retention.md §4](../features/storage-and-retention.md#4-flows) |
| Config into the SPA, deployment | §4 and §5 below |

## 3. Security design

### Trust boundaries

```mermaid
flowchart TB
    subgraph Untrusted["Untrusted: the browser (anything here can be forged)"]
        UI["SPA: hides what IAM would refuse (display only)"]
    end
    subgraph Identity["Identity (aws-shared-infra): decides who and what level"]
        T["Trigger Lambdas: allowlist + access claims"]
        IPool["Identity Pool: claims → session tags,<br/>our app client → our role"]
    end
    subgraph Boundary["Security boundary"]
        IAM["family-drive-authenticated policy:<br/>prefix + aws:PrincipalTag conditions"]
    end
    Data[("Files bucket")]
    Pipe["Family Drive pipelines: Deploy app run by hand → AWS (widest boundary)"]
    SPipe["aws-shared-infra pipelines (run by hand)"]

    UI -->|"ID token"| IPool
    T --> IPool
    IPool --> IAM
    UI -->|"signed requests"| IAM --> Data
    SPipe --> Identity
    Pipe --> Boundary
    Pipe --> Data
```

- **The browser is untrusted.** It holds real AWS credentials, so the UI's hiding of buttons is
  cosmetic; the IAM policy decides ([ADR 0010](../adr/0010-per-person-access-levels-in-ssm.md)).
- **Who gets in:** the allowlist, checked by both shared Cognito triggers, requiring a verified email
  ([ADR 0003](../adr/0003-allowlist-in-cognito-triggers.md), [ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)).
  Whoever can change `aws-shared-infra` or its SSM values decides who signs in and which role and
  tags they get: it is part of Family Drive's trust base.
- **What they can do:** the authenticated role's statements use `s3:prefix` and
  `aws:PrincipalTag/email`, `global_access`, `personal`, `trash`, `archive`. A missing tag fails closed (read-only
  `Global/`). Full table: [auth-and-access.md §3](../features/auth-and-access.md#the-authenticated-roles-statements).
- **Personal folders** are keyed by the `email` tag ([ADR 0009](../adr/0009-personal-folders-keyed-by-email.md)).
- **Deleted folder:** writers may write into their part of `Deleted/`; only `trash` reads or purges it
  ([ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md)).
- **Archived folder:** one folder; people with the `archive` tag list and read all of `Archived/`,
  including files archived from others' personal folders. With it, writers retrieve
  (`s3:RestoreObject`) anything, and archive into and unarchive from the parts whose original place
  they can write ([ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md),
  [ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md)).
- **Transport and hosting:** HTTPS everywhere; the foundation buckets deny non-TLS requests; the web
  bucket is private behind CloudFront OAC; CloudFront adds the security headers, a Content Security
  Policy with exact hosts (report-only until `csp_enforce`, #55) and a `Permissions-Policy`.
- **CORS** on the files bucket allows only the site's origin; `dev_origin` (e.g.
  `http://localhost:5173`) is added only while someone develops locally (#57).
- **Untrusted file content:** previews never run it (Markdown without HTML, PDF.js without scripts,
  SVG as `<img>`); downloads come from the S3 origin, never the app's
  ([file-preview.md §3](../features/file-preview.md#3-access-control)).
- **Google:** a separate `drive.readonly` token, kept in memory, sent only to Google
  ([ADR 0008](../adr/0008-google-drive-import-scope.md)).
- **Risks and accepted risks:** [security assessment, November 2026](../security/assessment-2026-11.md).

## 4. Data design

### S3 key layout

```
family-drive-files-<account>/
├── Global/<folders>/<name>                         shared drive
├── Personal/<email lower-case>/<folders>/<name>    one per person with "personal"
├── Archived/                                       Deep Archive, same paths as the originals
│   ├── Global/<folders>/<name>
│   └── Personal/<email>/<folders>/<name>
└── Deleted/
    ├── Global/<folders>/<name> (deleted <stamp> <tag>).<ext>
    └── Personal/<email>/<folders>/<name> (deleted <stamp> <tag>).<ext>
```

Folders are prefixes, with zero-byte `name/` placeholders for empty ones. No application metadata:
names, sizes, dates and content types are what S3 returns. Versioning, lifecycle and storage classes:
[storage-and-retention.md](../features/storage-and-retention.md).

### Configuration data

| Data | Lives in | Owner | Read by |
|---|---|---|---|
| Allowlist | SSM `/shared-infra/apps/family-drive/allowed_emails` (aws-shared-infra foundation) | owner, by hand | the shared triggers, on every sign-in and refresh |
| Access levels | SSM `/shared-infra/apps/family-drive/access` (`String`, JSON) | owner, by hand | the shared pre token generation trigger, on every sign-in and refresh (parsed there; nothing checks it before) |
| Sign-in Google OAuth client | SSM `/shared-infra/google_client_id`, `google_client_secret` | owner, by hand | aws-shared-infra plan → Cognito Google IdP |
| Drive import Google client ID, API key, project number | SSM `/family-drive/google_client_id`, `google_api_key`, `google_project_number` (`String`) | owner, by hand | app plan → outputs → `config.json` (`CHANGE_ME` = import not set up) |
| Budget alert addresses | SSM `/shared-infra/budget_alert_emails` | owner, by hand | aws-shared-infra foundation → budget notifications |
| Deleted retention | SSM `/family-drive/deleted_retention_days` | Terraform (foundation variable) | app plan → `config.json` |
| Custom domain, certificate ARN, hosted zone | SSM `/family-drive/custom_domain`, `certificate_arn`, `hosted_zone_id` | Terraform (foundation variables; `CHANGE_ME` = off) | app plan → CloudFront alias and certificate, Route 53 records, `app_url` |
| Terraform state | `family-drive-tfstate-<account>`: `foundation/`, `family-drive/` | pipelines | pipelines |

Hand-set parameters are created with a `CHANGE_ME` placeholder and `ignore_changes`. The app plan
stops only on unusable custom domain inputs (`terraform_data.foundation_inputs_check`); the Drive
import's placeholders don't block it, and sign-in's values belong to `aws-shared-infra`.

### Config flow into the SPA

```mermaid
flowchart LR
    SSM["SSM /family-drive/*"] -->|"data sources by name<br/>(infra/foundation_inputs.tf)"| TF["App stack resources"]
    SH["aws-shared-infra: user pool, app client<br/>family-drive, identity pool"] -->|"data sources by name<br/>(infra/shared_signin.tf)"| TF
    TF -->|"terraform output -json<br/>(infra/outputs.tf)"| WC["scripts/write-config.sh<br/>(all keys required)"]
    MF["web/src/configKeys.json<br/>(SPA key → Terraform output)"] --> WC
    MF --> LC
    WC --> CJ["web/public/config.json<br/>(git-ignored, uploaded no-cache)"]
    CJ -->|"fetch, no-store"| LC["loadConfig() → parseConfig()<br/>web/src/config.ts<br/>(all keys required; googleImport,<br/>deletedRetentionDays parsed)"]
    LC --> AO["toAmplifyOutputs()<br/>hand-built Gen 2 shape"]
    AO --> AC["Amplify.configure"]
```

The keys are listed once, in the manifest `web/src/configKeys.json`: `write-config.sh` reads it to
pick the outputs, and `loadConfig()` reads it to check `config.json`. Every key is required on both
sides; Google import's "not set up" state is the value `CHANGE_ME`, never a missing key.
`loadConfig()` returns parsed values (`googleImport` from `googleImportConfig()`,
`deletedRetentionDays` from `parseRetentionDays()`), so `App.tsx` doesn't parse. Two offline tests
in `ci.yml` (which `deploy.yml` runs before any apply) guard the path: `web/test/configContract.test.ts`
fails when the manifest names an output `infra/outputs.tf` doesn't declare, and
`web/test/writeConfig.test.ts` runs the script against a fixture through `TF_OUTPUT_JSON_FILE` and
`CONFIG_JSON_OUT`.

`config.json` is never committed or hard-coded; the OAuth redirect URIs it implies (`origin + "/"`)
must match the shared app client's callback URLs, set in `aws-shared-infra`
(`apps.family-drive.callback_origins`). Every app plan warns (`check "app_url_is_a_shared_callback"`
in `infra/shared_signin.tf`) when `app_url` isn't one of them.

## 5. Deployment design

### Two stacks

| | Foundation `infra/foundation/` | App `infra/` |
|---|---|---|
| Holds | files bucket, state bucket, SSM parameters, the app roles' permissions boundary | the authenticated role, CloudFront, web bucket, files bucket CORS, the custom domain's Route 53 records (if set) |
| Lifetime | retained: every resource `prevent_destroy` | disposable: destroy and rebuild freely |
| State | `s3://family-drive-tfstate-<account>/foundation/terraform.tfstate` | `…/family-drive/terraform.tfstate` |
| Applied by | `bootstrap.sh` (foundation pipeline, `AUTO_APPROVE=1`) | `ci/apply-app.sh` (app pipeline) |
| Finds the other | n/a | **by name**, through data sources (`aws_s3_bucket.files`, `aws_ssm_parameter.*`), never remote state; the shared sign-in the same way (`infra/shared_signin.tf`) |

Both stacks' AWS providers refuse any account but `160767496912` (`allowed_account_ids`).

[ADR 0004](../adr/0004-retained-foundation-and-disposable-app-stack.md). Rebuilding the app stack
keeps the files and settings and doesn't touch sign-in, but creates a new CloudFront URL.
With a custom domain (foundation variables `custom_domain`, `certificate_arn`, `hosted_zone_id`; [ADR 0014](../adr/0014-custom-domain-as-foundation-variables.md))
the alias records follow the new distribution, so the app's address stays the same. Without one, the
new address must be added to `apps.family-drive.callback_origins` in `aws-shared-infra` before
anyone can sign in there.

**`aws-shared-infra` must be applied before the app stack plans** (the data sources fail otherwise).
Destroying its root stack gives the user pool, app client and identity pool new IDs (the Cognito
domain `auth.linhwas.dev` keeps its name): re-run Family Drive's deploy afterwards so the role's trust
and `config.json` follow ([ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)).

### Pipelines

GitHub Actions decides **when**; CodePipeline does **the deploying**
([ADR 0017](../adr/0017-github-actions-starts-codepipeline-with-oidc.md)). No CodePipeline starts on a
push or has an approval stage. The workflows start them at an exact commit through `ci/start-pipeline.sh`,
signed in with OIDC as a `family-drive-gh-*` role that may only start and watch its own pipeline
(`ci/iam/github-trigger-roles.sh`). The account's GitHub OIDC provider belongs to `aws-shared-infra`'s
foundation; Family Drive only creates its own roles that trust it. Approvals are GitHub Environments, with the owner as the only reviewer.

| Workflow (GitHub Actions) | Trigger | Does |
|---|---|---|
| `ci.yml` (no AWS access) | every pull request; called by `deploy.yml` | lint, type-check, test and build the web app; `terraform fmt -check` and offline `validate` of both stacks; the SSM-list check (`ci/check-ssm-list.sh`: `bootstrap.sh`'s import list matches `ssm.tf`); Trivy IaC scan of `infra/` (fails on high or critical); Trivy dependency scan of the lockfile (fails on high or critical CVEs in runtime dependencies, exceptions in `.trivyignore`); both Trivy reports go to GitHub code scanning ([vulnerability-scanning.md](../security/vulnerability-scanning.md)); ShellCheck on every `*.sh`; actionlint on the workflows; docs indexes (`scripts/check-docs-index.mjs`) ([ADR 0016](../adr/0016-pull-request-checks-on-github-actions-with-oxlint.md)) |
| `deploy.yml` | by hand only (target, optional older commit of `main`); a push to `main` deploys nothing | `ci.yml` on the commit → if the target includes it: approve `foundation`, run the foundation pipeline → if the target includes it: approve `app`, run the deploy pipeline |
| `destroy.yml` | by hand, with the typed confirmation `destroy-family-drive` | approve `destroy`, run the destroy pipeline |
| Dependency updates (Dependabot) | weekly, Monday 09:00 Singapore | `.github/dependabot.yml`: one PR for the pinned actions, and for `web` one grouped minor/patch PR plus one per major (`@aws-amplify/ui-react-storage` always alone: it needs the manual re-check in `web/CLAUDE.md`). Each is checked by `ci.yml`; merging one deploys nothing until `deploy.yml` is run by hand |

`deploy.yml` and `destroy.yml` share the concurrency group `aws-app`: one AWS change at a time.

| CodePipeline (V2, `QUEUED`) | Started by | Runs |
|---|---|---|
| Foundation | `deploy.yml`, job `foundation` | `terraform fmt -check`, `bootstrap.sh`: init (or first-run local state then migrate), import existing parameters, buckets and the boundary policy, apply |
| Deploy | `deploy.yml`, job `app` | `ci/apply-app.sh` (below) |
| Destroy | `destroy.yml` | `ci/destroy-app.sh`: check the toolchain, init, `terraform destroy` of `infra/` only (never the shared sign-in) |

`ci/apply-app.sh`, in order:
1. `ci/app-env.sh`: check Terraform and Node (24.15+ or 26+, via `ci/check-node.mjs`). There are no Lambdas to build here any more.
2. `npm ci` and test the web app.
3. `terraform fmt -check`, `ci/tf-init.sh` (backend bucket from the account ID), `plan`, `apply`.
4. `scripts/deploy.sh` (with `WEB_DEPS_INSTALLED=1`): `write-config.sh`, `vite build`, upload, invalidate.

Each pipeline's role has least-privilege policies from `ci/iam/`: the foundation's inline, the app's as two
customer-managed policies (IAM's 10,240-character limit on a role's inline policies, which the starter
template's own inline policy shares, is too small for it). Adding a new AWS resource type means adding its
actions there and re-attaching **before** pushing. The pipelines don't update
their own roles. Every IAM role the app stack creates carries the `family-drive-boundary` permissions
boundary (foundation, #53), and the app pipeline can create or change a `family-drive-*` role only with it,
so it can't make a role with more than S3 on the files bucket's three prefixes. On the shared sign-in it
has only read access (list and describe the user pools, app clients and identity pools). What the app pipeline can still do with family files: list their names (`FilesBucketCorsOnly`,
#58), and read or write them through a role it creates or re-trusts inside that boundary. It can't make
itself or anything else an administrator. Its other known weakness (unprotected `main`) is #52.

### Caching on deploy

| Files | `Cache-Control` | Why |
|---|---|---|
| Hashed assets (`assets/*`, the PDF.js worker `.mjs` as `text/javascript`) | `public,max-age=31536000,immutable` | names change on every build |
| `index.html`, `config.json`, `amplify-storage-download/download-sw.js` | `no-cache` | entry points: browsers revalidate and pick up new builds and config |
| `manifest.webmanifest` (`application/manifest+json`), `icons/*` | `no-cache` | fixed names |

Old assets are removed only after the new entry points are up, then `/*` is invalidated. There is
deliberately no app service worker or offline cache ([ADR 0007](../adr/0007-pwa-without-offline-cache.md)).

## 6. Limits and failure modes

| Area | Limit or failure | Detail |
|---|---|---|
| Sign-in | removed person keeps access up to ~2 h (60 min tokens + 1 h credentials) | [auth-and-access.md §7](../features/auth-and-access.md#7-limits-and-failure-modes) |
| Credentials | 1 hour, refreshed by Amplify; refresh token 30 days | same |
| Listing | 100 rows per page; folder total from one LIST per 1,000 objects; fallback pager | [global-drive.md](../features/global-drive.md#opening-a-folder-and-counting-it) |
| Copy, Move, Delete, Restore | single `CopyObject`: files over 5 GB can't be moved or deleted from the app | [global-drive.md §7](../features/global-drive.md#7-limits-and-failure-modes) |
| Upload | multipart over 5 MiB; 160 GB per file | same |
| Preview | 50 MB for every type; presigned URLs at most 1 h | [file-preview.md §7](../features/file-preview.md#7-limits-and-failure-modes) |
| Edit | `.txt`, UTF-8, 1 MB; last write wins | [global-drive.md](../features/global-drive.md#edit-a-text-file) |
| Google import | runs in the tab (closing it stops it; re-run skips what's done); 500 MB per file; 3 at a time; Google token ~1 h | [google-import.md §7](../features/google-import.md#7-limits-and-failure-modes) |
| Recovery | 30 days of versions; `Deleted/` 30 days; no independent backup (accepted) | [storage-and-retention.md §7](../features/storage-and-retention.md#7-limits-and-failure-modes) |
| Access levels | a malformed `/shared-infra/apps/family-drive/access` stops every Family Drive sign-in until fixed; nothing checks it before | [auth-and-access.md §7](../features/auth-and-access.md#7-limits-and-failure-modes) |
| Deploy | `aws-shared-infra` not applied, or invalid custom domain inputs, stop the plan before any change; `app_url` missing from the shared callback URLs only warns | [deployment.md Troubleshooting](../deployment.md#troubleshooting) |
