# Architecture Definition Document

Family Drive's architecture in TOGAF's terms, scaled to a small family system: the structure and
deliverables of TOGAF, without enterprise process. It has three companions:
- [architecture-requirements.md](architecture-requirements.md): the Architecture Requirements Specification;
- [architecture-contract.md](architecture-contract.md): how changes must conform;
- [system-design.md](system-design.md): the detailed design one level below.

Decisions are recorded in [`docs/adr/`](../adr/) and linked here, not restated.

- **Version:** 1.1, 8 December 2026, describing `develop` at `f95f4ff` plus the change that stops Unarchive
  from erasing versions. Version 1.0 (14 November 2026) described `main` after #30 and #33.
- **Architecture authority:** the repository owner.

## 1. Scope, goals and constraints

**Scope.** A private file store for one family: a web app (installable on phones), its AWS
infrastructure, its deployment pipelines, and its use of Google for sign-in and Drive import.
Out of scope: other families or tenants, public sharing links, offline use, native apps.

**Goals.**
1. The family keeps its files in one place it controls, with a familiar Drive-like experience.
2. Only invited people get in; each person can be given more or less access.
3. A mistake is recoverable for 30 days.
4. It costs a few dollars a month and needs no server to run, patch or pay for while idle.
5. One person can operate it, with everything deployed from the repository.

**Constraints.**
- No backend and no database ([ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md)).
- AWS in `ap-southeast-1`; Google as the only identity provider.
- A small budget: no paid backup, monitoring or WAF (#54, #56 won't fix).
- A third-party file UI (AWS Storage Browser) rather than a hand-built one ([ADR 0002](../adr/0002-storage-browser-without-amplify-backend.md)).

## 2. Architecture principles

| # | Principle | Rationale | Implication | ADR |
|---|---|---|---|---|
| P1 | **No backend, no database** | Nothing to run, patch or pay for while idle | Features run in the browser or as S3-native rules; long work runs in the tab | [0001](../adr/0001-no-backend-browser-talks-to-s3.md) |
| P2 | **S3 is the only source of truth** | One place for data and metadata | No app metadata store; state is keys, names and S3 properties | [0001](../adr/0001-no-backend-browser-talks-to-s3.md) |
| P3 | **IAM is the security boundary** | The browser holds real credentials | Every permission is an IAM condition; the UI only hides | [0009](../adr/0009-personal-folders-keyed-by-email.md), [0010](../adr/0010-per-person-access-levels-in-ssm.md) |
| P4 | **Configuration, not admin screens** | Changes are rare and made by the owner | Allowlist and access levels are SSM values in `aws-shared-infra`, read by the shared triggers on every sign-in | [0003](../adr/0003-allowlist-in-cognito-triggers.md), [0010](../adr/0010-per-person-access-levels-in-ssm.md) |
| P5 | **Retained data, disposable app** | Rebuilding the app must never risk the files | Two Terraform stacks; the app finds the foundation by name | [0004](../adr/0004-retained-foundation-and-disposable-app-stack.md) |
| P6 | **Recover mistakes, don't prevent every action** | A family trusts each other | Versioning and the Deleted folder instead of fine-grained roles | [0006](../adr/0006-everyone-can-delete-versioning-is-the-safety-net.md), [0011](../adr/0011-delete-moves-to-a-deleted-folder.md) |
| P7 | **Everything as code, deployed by pipeline** | One operator, repeatable rebuilds | Terraform for all infrastructure; least-privilege pipeline roles | [0004](../adr/0004-retained-foundation-and-disposable-app-stack.md) |
| P8 | **Cheapest option that never blocks a read** | Small budget, unpredictable access | Intelligent-Tiering without archive tiers; lifecycle rules over code. Scoped exception: the Archived folder, where a person archives files they won't open and a read waits for a retrieval | [0012](../adr/0012-deleted-folder-auto-empties-after-30-days.md), [0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md), [0022](../adr/0022-archived-folder-in-glacier-deep-archive.md) |

## 3. Business architecture

### Actors and roles

| Actor | Role | Defined by |
|---|---|---|
| Family member (reader) | Browse, preview and download the shared drive | allowlist; no entry in `access`, or `"global": "read"` |
| Family member (writer) | Also upload, organise, edit, delete and import in the shared drive | `"global": "write"` |
| Folder owner | Has a private folder | `"personal": true` |
| Trash manager | Restores and permanently removes deleted files | `"trash": true` |
| Archive holder | Sees the whole Archived folder; archives and unarchives where they can write, retrieves if they write anywhere | `"archive": true` ([ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md)) |
| Owner / operator | Invites people, sets access, deploys, recovers from the console | AWS account and repository owner |
| Outsider | A Google user not invited | refused at sign-in |

### Capabilities

```mermaid
flowchart LR
    subgraph Access
        A1["Sign in with Google"]
        A2["Invite or remove a person"]
        A3["Set a person's access level"]
    end
    subgraph Files
        F1["Browse and search"]
        F2["Upload and create folders"]
        F3["Preview and download"]
        F4["Copy, Move, Edit"]
        F5["Import from Google Drive"]
    end
    subgraph Privacy
        P1["Keep files private (personal folder)"]
    end
    subgraph Recovery
        R1["Delete to the Deleted folder"]
        R2["Restore, delete permanently"]
        R3["Recover an old version (console)"]
    end
    subgraph Archive
        AR1["Archive to the Archived folder"]
        AR2["Retrieve (Bulk, 7 days)"]
        AR3["Unarchive"]
    end
    A2 --> A1
    A3 --> F2
    A3 --> P1
    A3 --> R2
    A3 --> AR1
    AR2 --> AR3
```

### Business rules

- Only allowlisted, Google-verified emails get in ([ADR 0003](../adr/0003-allowlist-in-cognito-triggers.md)).
- Everyone signed in can read the shared drive; writing there is per person ([ADR 0010](../adr/0010-per-person-access-levels-in-ssm.md)).
- A personal folder is visible only to its owner in the app ([ADR 0009](../adr/0009-personal-folders-keyed-by-email.md)). A file its owner archives moves to the one Archived folder, which everyone with the `archive` flag sees in full; Archive warns about it ([ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md)).
- Move and Google import never overwrite a file; Restore never puts a file over another.
- Delete in the app moves to `Deleted/`; files there are removed after 30 days ([ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md), [0012](../adr/0012-deleted-folder-auto-empties-after-30-days.md)).
- Saving an edited text file is last-write-wins; versioning is the undo (#45).

**Baseline = target** for the business domain: the capabilities above all exist. The UI refresh (#13)
changes how they look, not what they are.

## 4. Data architecture

### Data entities

```mermaid
erDiagram
    PERSON ||--o| ACCESS_LEVEL : "has (SSM access)"
    PERSON ||--o| PERSONAL_FOLDER : "owns when personal"
    PERSON }o--|| ALLOWLIST : "listed in"
    FILE }o--|| LOCATION : "lives under"
    FILE ||--|{ VERSION : "has (versioning)"
    DELETED_FILE ||--|| FILE : "is a stamped copy of"
    ARCHIVED_FILE ||--|| FILE : "is a Deep Archive copy of"
    LOCATION ||--o{ FILE : contains
    PERSONAL_FOLDER ||--|| LOCATION : "is a"
```

| Entity | Stored as | Owner | Retention |
|---|---|---|---|
| File | S3 object under `Global/` or `Personal/<email>/` | the family | until deleted; old versions 30 days |
| Version | S3 object version | S3 | noncurrent 30 days (1 day under `Deleted/`) |
| Deleted file | object under `Deleted/…` with a stamped name | trash managers | 30 days |
| Archived file | object at `Archived/<original key>` in `DEEP_ARCHIVE`; a retrieved copy is readable for 7 days | archive holders | until unarchived; then its version is noncurrent for 30 days |
| Location | a prefix (`Global/`, `Personal/<email>/`, `Deleted/`, `Archived/`) | IAM policy | permanent |
| Person, allowlist | SSM `/shared-infra/apps/family-drive/allowed_emails` (`aws-shared-infra`) | owner | until edited |
| Access level | SSM `/shared-infra/apps/family-drive/access` (JSON, `aws-shared-infra`) | owner | until edited |
| App configuration | SSM parameters → `config.json` | owner / Terraform | per deploy |
| Infrastructure state | S3 `family-drive-tfstate-<account>` | pipelines | all versions kept |

**Metadata:** only what S3 returns (key, size, last modified, content type, storage class). The
Deleted folder's original path is encoded in the key, not in object metadata (ADR 0011).

**Detail:** [storage-and-retention.md](../features/storage-and-retention.md) (layout, versioning,
lifecycle, classes), [system-design.md §4](system-design.md#4-data-design) (config flow).

**Baseline = target.** One access-flag validator (#41, now in `aws-shared-infra`'s triggers) and one
config contract (#42, `web/src/configKeys.json`) are done.

## 5. Application architecture

```mermaid
flowchart TB
    subgraph SPA["Single-page app (React, Vite)"]
        Shell["Shell: config, Amplify, routing"]
        SB["AWS Storage Browser"]
        subgraph Features["Custom features"]
            Move
            Trash["Deleted folder"]
            Edit["Edit text"]
            Import["Google import"]
            Pager
            Preview["Preview viewers"]
            Archive["Archived folder"]
        end
        Shell --> SB --> Features
    end
    subgraph Identity["Identity services (aws-shared-infra)"]
        Cognito["Cognito user pool + managed login"]
        Triggers["Allowlist triggers (Lambda)"]
        IdP["Identity Pool"]
    end
    Store[("S3 files bucket")]
    GoogleSvc["Google: sign-in, Drive API, Picker"]

    Shell --> Cognito --> Triggers
    Shell --> IdP
    SB --> Store
    Features --> Store
    Import --> GoogleSvc
    Cognito --> GoogleSvc
```

### Application / data matrix

| Application component | Global/ | Personal/ | Deleted/ | Archived/ | SSM | Google |
|---|---|---|---|---|---|---|
| Storage Browser (list, upload, download, copy, create folder) | R/W | R/W (own) | R | R | | |
| Move, Edit | R/W | R/W (own) | | | | |
| Deleted folder | W (restore) / delete | W (restore, own) / delete | R/W/purge | | | |
| Archived folder (Archive, Retrieve, Unarchive) | W (unarchive) / delete (archive) | W (unarchive, own) / delete (archive, own) | | R/W/retrieve/delete (unarchive) | | |
| Pager count | R (list) | R (list, own) | R (list) | R (list) | | |
| Preview viewers | R | R (own) | R | R (retrieved) | | |
| Google import | W | W (own) | | | | R (Drive) |
| Allowlist triggers (`aws-shared-infra`) | | | | | R (every sign-in) | |

**Baseline = target.** One Location policy (#38), one drive-storage seam (#39), and a drive host
(`web/src/driveHost/`) that takes the list of features in `web/src/features.ts` (#40). The UI follows a
Google Drive-style layout (#13). Detail: [system-design.md §1](system-design.md#1-components).

## 6. Technology architecture

```mermaid
flowchart LR
    subgraph AWS["AWS ap-southeast-1"]
        subgraph Edge
            CF["CloudFront + OAC"]
        end
        subgraph Shared["aws-shared-infra (not this system)"]
            L["Lambda triggers"]
            CUP["Cognito user pool, auth.linhwas.dev"]
            CIP["Cognito Identity Pool"]
        end
        subgraph IdentitySvc["Identity"]
            STS
            IAM
        end
        subgraph StorageSvc["Storage"]
            S3F[("S3 files: versioned, lifecycle, Intelligent-Tiering, Deep Archive in Archived/")]
            S3W[("S3 web")]
            S3S[("S3 state")]
            SSM["SSM Parameter Store"]
        end
        subgraph Delivery
            CP["CodePipeline (3) + CodeConnections"]
        end
    end
    GH["GitHub Actions: checks + environment approval"] -->|"OIDC: start pipeline"| CP
    GC["Google Cloud: OAuth client, Drive API, Picker API"]
```

### Technology / application matrix

| Technology | Used by | Version / setting |
|---|---|---|
| React 19, Vite 8, TypeScript | SPA | Node 24.15+ or 26+ (not 25) to build |
| AWS Amplify JS v6, Storage Browser (`@aws-amplify/ui-react-storage` 3.x) | SPA | client library only, no Amplify backend |
| `@aws-sdk/client-s3` (lazy) | Deleted folder, Edit, Archived folder | version, restore and storage-class APIs Amplify lacks |
| `react-pdf` (PDF.js), `react-markdown` + `remark-gfm` | Preview | lazy PDF |
| Cognito, trigger Lambdas, Identity Pool | Sign-in | owned by `aws-shared-infra` ([ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)), not part of this system |
| Terraform ≥ 1.10, AWS provider ~> 6.0 | Both stacks | S3 backend with lockfile |
| CodePipeline V2, Commands action | Deploy | Terraform 1.16.6 installed per run; started only by GitHub Actions, by hand (ADR 0017, 0021) |
| GitHub Actions + Environments, OIDC | Checks, deciding when to deploy, approvals | `ci.yml`, `deploy.yml`, `destroy.yml` |
| Google Identity Services, Picker, Drive API v3 | Sign-in, import | `drive.readonly` |

**Baseline = target.** `main` is protected and every pipeline run is gated by an approval in a GitHub Environment (#52, #92).

## 7. Security architecture

### Trust boundaries and controls

```mermaid
flowchart TB
    Outsider["Outsider (Google user)"] -->|"refused: ACCESS_DENIED"| Triggers
    Member["Family member's browser (untrusted)"] -->|"OAuth + PKCE"| Cognito
    Cognito --> Triggers["Allowlist + access claims"]
    Member -->|"ID token"| IdPool["Identity Pool: claims to session tags"]
    IdPool --> Role["IAM role policy: prefix + tag conditions"]
    Member -->|"SigV4"| Role --> Files[("Files bucket: TLS-only, private, versioned")]
    Repo["GitHub main"] -->|"checks, approval, OIDC start"| Pipelines["Pipeline roles"] --> AWSRes["All app and foundation resources"]
```

| Layer | Control | Where |
|---|---|---|
| Identity | Google-only sign-in, verified email, allowlist on every token issue | `aws-shared-infra/` (`cognito.tf`, `functions/cognito-triggers/`), `infra/shared_signin.tf` |
| Authorisation | Role policy with `s3:prefix` and `aws:PrincipalTag/{email,global_access,personal,trash,archive}`; fails closed | `infra/identity.tf` |
| Session | 60-minute tokens, 1-hour credentials, 30-day refresh, server-side token check | `aws-shared-infra/` (`cognito.tf`, `identity_pool.tf`), `infra/identity.tf` |
| Data | SSE-S3, TLS-only bucket policies, public access blocked, versioning | `infra/foundation/` |
| Application | No rendering of file content as code (Markdown without HTML, PDF.js without scripts); React escaping; security headers and a Content Security Policy (#55) | `web/src/preview/`, `infra/web.tf` |
| Third party | Google token in memory only, sent only to Google; API key restricted | `web/src/googleImport/` |
| Delivery | Least-privilege pipeline policies; lockfiles and `npm ci`; pinned Terraform | `ci/iam/`, `ci/` |

### Baseline and target

**Baseline:** as reviewed in the [security assessment](../security/assessment-2026-11.md): nothing
exploitable by an outsider; the widest boundary is the pipelines.

**Done:** protected `main` and gated pipelines (#52), a permissions boundary on pipeline-created roles
(#53), a Content Security Policy (#55, still report-only), no localhost trust in production (#57) and
small hardening (#58). **Target:** enforce the CSP (target 1.1.0, G2).

**Accepted, not targeted:** no independent backup (#54) and no detection or alarms (#56), for cost.

## 8. Gap analysis

The gaps this section listed in version 1.0 are closed: #13, #19, #38–#42, #52, #53, #55, #57 and #58.
The current baseline and gaps are in [baseline 1.2.0](baseline/1.2.0.md) and
[target 1.1.0](target/1.1.0.md) (target 1.0.0, D7).

## 9. Architecture decisions

| ADR | Decision |
|---|---|
| [0001](../adr/0001-no-backend-browser-talks-to-s3.md) | No backend: the browser talks to S3 directly |
| [0002](../adr/0002-storage-browser-without-amplify-backend.md) | Storage Browser without Amplify's backend tooling |
| [0003](../adr/0003-allowlist-in-cognito-triggers.md) | The allowlist is enforced by Cognito triggers |
| [0004](../adr/0004-retained-foundation-and-disposable-app-stack.md) | Retained foundation stack, disposable app stack |
| [0005](../adr/0005-fixed-cognito-domain.md) | Fixed Cognito domain (superseded by 0025) |
| [0006](../adr/0006-everyone-can-delete-versioning-is-the-safety-net.md) | Versioning is the safety net (superseded for permissions by 0010) |
| [0007](../adr/0007-pwa-without-offline-cache.md) | Installable, no offline cache |
| [0008](../adr/0008-google-drive-import-scope.md) | Google import uses `drive.readonly` |
| [0009](../adr/0009-personal-folders-keyed-by-email.md) | Personal folders keyed by email, enforced by principal tags |
| [0010](../adr/0010-per-person-access-levels-in-ssm.md) | Per-person access levels in SSM, enforced by session tags |
| [0011](../adr/0011-delete-moves-to-a-deleted-folder.md) | Delete moves to a Deleted folder |
| [0012](../adr/0012-deleted-folder-auto-empties-after-30-days.md) | The Deleted folder empties itself after 30 days |
| [0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md) | Intelligent-Tiering without archive tiers (outside `Archived/`) |
| [0014](../adr/0014-custom-domain-as-foundation-variables.md) | Custom domain as foundation variables |
| [0015](../adr/0015-drive-look-material-3-with-google-fonts.md) | Drive-style look in Material Design 3 |
| [0016](../adr/0016-pull-request-checks-on-github-actions-with-oxlint.md) | Pull-request checks on GitHub Actions, linted with oxlint |
| [0017](../adr/0017-github-actions-starts-codepipeline-with-oidc.md) | GitHub Actions starts the CodePipelines with OIDC |
| [0018](../adr/0018-no-backup-copy-within-a-two-dollar-budget.md) | No backup copy within about $2 a month |
| [0019](../adr/0019-usage-line-in-the-token-trigger.md) | Active use counted from one log line per token issue |
| [0020](../adr/0020-writers-restore-earlier-versions.md) | Writers can restore earlier versions where they can write |
| [0021](../adr/0021-deploys-run-only-by-hand.md) | Deploys run only by hand |
| [0022](../adr/0022-archived-folder-in-glacier-deep-archive.md) | Archived folder in S3 Glacier Deep Archive |
| [0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md) | Sign-in moves to `aws-shared-infra`, in account 160767496912 |
| [0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md) | One Archived folder, seen in full by everyone with the `archive` flag |
| [0025](../adr/0025-sign-in-at-the-shared-custom-domain.md) | Sign-in at the shared custom domain `auth.linhwas.dev` |
| [0026](../adr/0026-heic-photos-converted-in-the-browser.md) | HEIC photos converted to JPEG in the browser, without a CSP change |

## 10. Risks and mitigations

| Risk | Impact | Mitigation | Status |
|---|---|---|---|
| A push to `main` (or a compromised GitHub account) changes AWS | Account takeover, data loss | Branch protection, approval in a GitHub Environment for every pipeline run, OIDC trigger roles that can only start a pipeline, permissions boundary | Gated (#52, #92); boundary in place (#53) |
| Files lost with no second copy | Family photos gone | Versioning (30 days), `Deleted/`, `prevent_destroy` | Accepted (#54) |
| Unnoticed misuse or cost spike | Late discovery | Manual checks; incident steps in the security assessment | Accepted (#56) |
| XSS steals the 30-day refresh token | Ongoing access to files | Careful viewers; CSP | #55: shipped report-only, enforce after checking |
| A Storage Browser upgrade breaks custom parts | Broken layout or actions | Pinned behaviour notes, playground re-check, feature seam | CLAUDE.md, #40 |
| Google changes the import scope rules or Testing limits | Import stops | ADR 0008 notes the switch-back path | Watch |
| Dependency end of life (the trigger runtimes are `aws-shared-infra`'s) | Deploys or sign-in break | CVE scan in CI; track deprecation dates | CVEs checked on every pull request and deploy; runtimes by hand ([vulnerability-scanning.md](../security/vulnerability-scanning.md), #22) |
