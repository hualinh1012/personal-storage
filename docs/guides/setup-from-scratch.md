# Set up Family Drive from scratch

A step-by-step guide for a developer: from nothing (no Family Drive resources, a fresh clone) to a
working Family Drive you can sign in to, plus local development. Follow the steps in order; each ends
with **Check** (what you should see) and points to the fix if it doesn't.

Family Drive signs in through shared resources from the separate repository `aws-shared-infra`
([ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)): the user pool with Google sign-in, the
allowlist triggers, the identity pool, the GitHub OIDC provider and the cost budgets. This guide sets up
Family Drive on top of it, in the same AWS account. `aws-shared-infra`'s own README is the guide for that
repository; the steps below say when to follow it.

Once it's running, day-to-day operations, the end-to-end test checklist and troubleshooting are in
[deployment.md](../deployment.md). How it all works is in [system design](../architecture/system-design.md)
and [`docs/features/`](../features/).

Placeholders used throughout: `<account-id>` (your 12-digit AWS account ID; `160767496912` for this
deployment, which both Terraform stacks insist on: change `account_id` in `infra/variables.tf` and
`infra/foundation/main.tf` for another account), `you@gmail.com`, `<app_url>` (the app's address: `https://<your domain>`, e.g. `https://drive.linhwas.dev`, or `https://<id>.cloudfront.net` without a custom domain;
known after step 7). Never paste real secrets into chats, tickets or commits.

## Step 0. What you'll end up with

```mermaid
flowchart LR
    GH["GitHub Actions: checks, then your approval"] -->|"starts, via OIDC"| FP["Foundation pipeline"]
    GH -->|"starts, via OIDC"| AP["App pipeline"]
    FP --> F["Foundation stack: files bucket, state bucket, SSM settings"]
    AP --> A["App stack: authenticated role, CloudFront, web bucket"]
    S["aws-shared-infra: Cognito + Google sign-in, allowlist Lambdas, Identity Pool"] -->|"found by name"| A
    U["Family member's browser"] -->|"site"| A
    U -->|"sign-in"| S
    U -->|"files, directly"| F
    G["Google Cloud: OAuth clients, Drive and Picker APIs"] --- S
    G --- A
```

- **Foundation** (`infra/foundation/`): kept forever; holds the family's files and the settings.
- **App** (`infra/`): can be destroyed and rebuilt at any time.
- **Shared sign-in** (`aws-shared-infra`): its own stacks and pipelines; Family Drive only reads it.
- Three pipelines in AWS CodePipeline: foundation, app deploy and destroy. GitHub Actions starts them
  after its checks pass and you approve ([ADR 0017](../adr/0017-github-actions-starts-codepipeline-with-oidc.md));
  none starts on a push by itself.

About an hour end to end, most of it waiting for pipelines and CloudFront, plus the time for
`aws-shared-infra` if it isn't there yet.

## Step 1. Accounts and tools

**Accounts:**
- An **AWS account** where you can act as an administrator (for this setup only; the pipelines get
  narrow roles). Region: `ap-southeast-1` (Singapore).
- **`aws-shared-infra` applied in that account**, both its stacks (its README, steps 1 to 7), with
  `family-drive` in its `apps` (it is there by default). Leave `authenticated_role_name` unset for now:
  the role doesn't exist until step 7. Check it out at `aws-shared-infra/` in this repository (git-ignored)
  to read and change it.
- A **Google account** with access to [Google Cloud Console](https://console.cloud.google.com/), and
  the **Google Cloud project** that holds the shared sign-in client (`aws-shared-infra`'s README, step 5).
  The Drive import's client goes in the same project (step 10).
- A **GitHub account** with the repository (`hualinh1012/personal-storage`, or your fork), deploying
  from `main`.

**Tools on your machine**, with the version each needs:

| Tool | Version | Check |
|---|---|---|
| git | any recent | `git --version` |
| Node.js | 24.15+ or 26+, not 25 (Vite 8, Vitest 5, jsdom 31) | `node --version` |
| AWS CLI | v2 | `aws --version` |
| Terraform | ≥ 1.10 (the pipelines use 1.16.6) | `terraform version` |
| jq | any | `jq --version`; used to check JSON, above all the access levels (step 6) |

Sign the AWS CLI in to the account as an administrator (`aws configure sso` or access keys), then:

```bash
aws sts get-caller-identity --query Account --output text
```

**Check:** it prints your `<account-id>`. Keep it: bucket names and the Cognito domain include it.
Then check the shared sign-in is there:

```bash
aws cognito-idp list-user-pools --region ap-southeast-1 --max-results 10 --query "UserPools[?Name=='shared-infra'].Id" --output text
```

**Check:** it prints one user pool ID. If it prints nothing, apply `aws-shared-infra` first.

## Step 2. Clone and run locally, without AWS

Proves the toolchain before anything touches AWS.

```bash
git clone https://github.com/hualinh1012/personal-storage.git && cd personal-storage
```

```bash
npm ci --prefix web && npm test --prefix web
```

```bash
npm run dev --prefix web
```

Open `http://localhost:5173/playground.html`, then `http://localhost:5173/playground.html?view=drive`.

**Check:** the tests pass; the playground shows the Markdown and PDF viewers, and `?view=drive`
shows the real drive screen with sample files (Upload, Move, Delete and Restore work on them). The app
itself at `/` needs `web/public/config.json`, which step 11 creates.

**If it fails:** `Node >= 24.15 (24.x) or >= 26 required` means switching to Node 24.15+ or 26; 25.x is rejected too.

## Step 3. Connect GitHub to AWS and protect `main`

### 3.1 Connect GitHub and protect `main`

1. AWS console → **Developer Tools → Settings → Connections → Create connection** → GitHub (or reuse the
   one `aws-shared-infra` uses).
2. Install the **AWS Connector for GitHub** app. Give it access to **only this repository** unless you
   use the connection for other repositories too (this deployment does: it's installed for all of them,
   the owner's choice in #52).
3. Wait until the connection shows **Available**.
4. **Required.** On GitHub: **Settings → Rules → Rulesets → New branch ruleset** for `main`: require a
   pull request before merging, block force pushes and deletion. Only commits on `main` can deploy,
   so this is the main control on what can reach production (#52). With a single maintainer, set the
   required approvals to **0**: GitHub doesn't let you approve your own pull request.

5. **Required.** Create `develop` from `main` and give it the same ruleset. Pull requests, the factory's
   and Dependabot's (`target-branch: develop`), go to `develop`; a release merges `develop` into `main`.

**Check:** the connection is **Available**; pushing straight to `main` or `develop` is refused.

### 3.2 Let GitHub Actions start the pipelines

GitHub Actions starts every pipeline, after its checks pass and you approve. It signs in to AWS with
OIDC, so no AWS key is stored in GitHub ([ADR 0017](../adr/0017-github-actions-starts-codepipeline-with-oidc.md)).

1. **Trigger roles.** As an administrator, run:

   ```bash
   bash ci/iam/github-trigger-roles.sh
   ```

   The account's GitHub OIDC provider belongs to `aws-shared-infra`'s foundation; the script uses it (it
   creates one only if it's missing). It creates three roles. Each one trusts only one GitHub Environment of
   this repository and can only start and watch one pipeline:
   - `family-drive-gh-foundation` → environment `foundation` → pipeline `family-drive-foundation`
   - `family-drive-gh-deploy` → `app` → `family-drive-deploy`
   - `family-drive-gh-destroy` → `destroy` → `family-drive-destroy`

   Give your pipelines those names in steps 4, 7 and 12. If you use other names, pass them to the script
   (`FOUNDATION_PIPELINE=… DEPLOY_PIPELINE=… DESTROY_PIPELINE=…`), and use them in the next item. For a
   fork, also pass `REPO=<owner>/<name>`.
2. **Repository variables.** GitHub → **Settings → Secrets and variables → Actions → Variables**: set
   `AWS_ACCOUNT_ID` to your account ID. Set `FOUNDATION_PIPELINE`, `DEPLOY_PIPELINE` and `DESTROY_PIPELINE`
   only if your names differ. The script prints all four at the end. None of them is a secret.
3. **Environments.** GitHub → **Settings → Environments**: create `foundation`, `app` and `destroy`. For
   each one:
   - **Required reviewers:** yourself. Leave **Prevent self-review** off: you approve your own runs.
   - **Deployment branches and tags:** selected branches, `main` only.
4. GitHub → **Settings → Actions → General → Fork pull request workflows from outside collaborators**:
   **Require approval for all external contributors**.

**Check:** the three roles exist in IAM, each with a trust naming the subject the script printed:
`repo:<owner>@<id>/<name>@<id>:environment:<env>` with GitHub's immutable subjects (or
`repo:<owner>/<name>:environment:<env>` without them). The script reads it from
`gh api repos/<owner>/<name>/actions/oidc/customization/sub --jq .sub_claim_prefix`.
The three environments each show one required reviewer.

## Step 4. Foundation: buckets and settings

The foundation creates the files bucket, the Terraform state bucket and the SSM parameters (with a
`CHANGE_ME` placeholder). Every resource has `prevent_destroy`.

### 4.1 Create the foundation pipeline

1. **CodePipeline → Create pipeline**: a V2 pipeline built from scratch (or the Terraform starter template),
   named `family-drive-foundation` (or the name you gave in step 3.2). Execution mode: **Queued**.
2. **Source stage:** GitHub (via GitHub App): the connection from step 3, the repository, branch `main`,
   default output artifact format. Keep the source action's default name, **`CodeConnections`**: GitHub starts
   runs at a commit by this name (set the repository variable `SOURCE_ACTION` if yours differs).
3. **No trigger:** untick **Start the pipeline on source code change** and remove any triggers.
   GitHub Actions starts it (`deploy.yml`) after you approve in the `foundation` environment. The
   foundation can change the bucket that holds the family's files, so it never applies without you looking (#52).
4. **No approval stage:** the approval is the GitHub Environment.
5. **Deploy stage:** an action of type **Commands**, input artifact = Source, commands:

   ```bash
   dnf install -y dnf-plugins-core
   dnf config-manager --add-repo https://rpm.releases.hashicorp.com/AmazonLinux/hashicorp.repo
   dnf install -y terraform-1.16.6
   terraform fmt -check -recursive infra/foundation
   AUTO_APPROVE=1 bash infra/foundation/bootstrap.sh
   ```

### 4.2 Give the pipeline its permissions

The Commands action runs as the pipeline's service role (shown under the pipeline's **Settings**).
Attach the repository's least-privilege policy to it:

```bash
aws iam put-role-policy --role-name <foundation-pipeline-role> --policy-name family-drive-foundation --policy-document file://ci/iam/foundation-pipeline-policy.json
```

Besides the buckets and parameters, the foundation creates `family-drive-boundary`, the permissions
boundary every app role must carry (#53); the app pipeline can't create roles without it, so the
foundation always runs first.

The policy names the account, the artifact bucket and the region. If your account ID differs from the
one in the file, replace it first; if your artifact bucket isn't named `codepipeline-ap-southeast-1-*`
(Pipeline → **Settings → Artifact store**), edit the `PipelineArtifacts` statement.

### 4.3 Run it

Creating the pipeline starts its first run at once; that is this step. Later runs: **Actions → Deploy app →
Run workflow**, target `foundation`, then approve. A change under `infra/foundation/` deploys the same way once it is merged into `main`: nothing runs on a push.

What `bootstrap.sh` does:
- **First run:** the state bucket doesn't exist yet, so it applies with local state inside the build
  container, then migrates the state to `s3://family-drive-tfstate-<account-id>/foundation/terraform.tfstate`.
- **Existing parameters or buckets** (created by hand, or left by a failed first run) are imported, not
  recreated; their values are kept.
- **Later runs** only apply changes and never overwrite the hand-set SSM values. The Terraform-owned ones
  (`custom_domain`, `certificate_arn`, `hosted_zone_id`, `deleted_retention_days`) follow `infra/foundation/main.tf`.

Alternatively, run it once from your machine as an administrator: `bash infra/foundation/bootstrap.sh`
(it asks before applying).

**Check:** the log ends with `Apply complete!` and the outputs
`files_bucket = "family-drive-files-<account-id>"` and `tfstate_bucket = "family-drive-tfstate-<account-id>"`.

**If it fails:** `AccessDenied …` means the policy isn't attached to the role the action runs as;
`Terraform initialized in an empty directory` means Terraform ran at the repo root instead of through the script;
`Error: AWS account ID not allowed` means the CLI is signed in to another account than `account_id`.

## Step 5. Google OAuth client and consent screen

Sign-in uses the **shared** Google OAuth client, which `aws-shared-infra` owns: its README creates it
(step 5), stores its ID and secret in `/shared-infra/google_client_id` and `/shared-infra/google_client_secret`,
and registers its redirect URI (step 7). Family Drive has no sign-in client or secret of its own. In that
client's Google Cloud project:

1. **Google Auth Platform → Branding** (or **OAuth consent screen**): an app name and your support email.
   Everyone who signs in to any product on the shared pool sees this name.
2. **Audience:** user type **External**, publishing status **Testing**. Under **Test users**, add yourself
   and every family member. In Testing, only test users can sign in (limit 100).
   Publishing would skip the test-user list, but it isn't an option once Google Drive import is set up
   (step 10): its restricted scope would need Google's verification and a security assessment.
3. **Data access (scopes):** `openid`, `email`, `profile`. Google Drive import adds `drive.readonly` in step 10.

**Check:** `aws ssm get-parameter --region ap-southeast-1 --name /shared-infra/google_client_id --query Parameter.Value --output text`
prints a client ID ending in `.apps.googleusercontent.com`; your Google account is a test user.

## Step 6. Set the settings in SSM

Who may sign in, and what each person may do, are set in **`aws-shared-infra`'s** parameters (its
foundation created them with `CHANGE_ME`). The shared triggers read them at every sign-in and refresh, so
no pipeline needs to run after a change.

```bash
aws ssm put-parameter --region ap-southeast-1 --overwrite --name /shared-infra/apps/family-drive/allowed_emails --value 'you@gmail.com,mom@gmail.com'
```

**Access levels** ([ADR 0010](../adr/0010-per-person-access-levels-in-ssm.md)) are JSON. Write them to
`access.json` (keep it out of the repo):

```json
{
  "you@gmail.com": { "global": "write", "personal": true, "trash": true },
  "mom@gmail.com": { "global": "read", "personal": true },
  "kid@gmail.com": { "global": "read" }
}
```

Check it, then store it:

```bash
jq . access.json
```

```bash
aws ssm put-parameter --region ap-southeast-1 --overwrite --name /shared-infra/apps/family-drive/access --type String --value file://access.json
```

- `global` (required): `"write"` can upload, overwrite, delete, move, create folders and import in the
  shared drive; `"read"` can only browse, preview and download it.
- `personal` (optional, default `false`): the person gets a private folder.
- `trash` (optional, default `false`): the person sees the **Deleted** folder and can restore, delete
  permanently and empty it. Give it to at least one person.
- Emails match case-insensitively and should also be in `allowed_emails` (an entry for someone not
  allowlisted does nothing). Anyone allowlisted with no entry gets read-only shared drive, no personal
  folder and no Deleted folder.
- **Nothing checks this value before it's used.** A malformed one (bad JSON, an unknown key, a `global`
  other than `read`/`write`, a flag that isn't `true`/`false`, the same email twice) makes every Family
  Drive sign-in fail until it's fixed.

Family Drive's own parameters, in its foundation:

| Parameter | Type | Value |
|---|---|---|
| `/family-drive/google_client_id` | String | The Drive import's OAuth client ID. Leave `CHANGE_ME` until step 10 |
| `/family-drive/google_api_key` | String | Leave `CHANGE_ME` until step 10 |
| `/family-drive/google_project_number` | String | Leave `CHANGE_ME` until step 10 |
| `/family-drive/deleted_retention_days` | String | **Set by Terraform; don't edit** |
| `/family-drive/custom_domain`, `certificate_arn`, `hosted_zone_id` | String | **Set by Terraform; don't edit** (custom domain, optional) |

None of them blocks the app pipeline: while the three Google values are `CHANGE_ME`, the import says it
isn't set up yet.

**Cost alerts** are `aws-shared-infra`'s: its foundation has an account-wide budget and a `family-drive`
budget filtered on the `Project` tag, emailing `/shared-infra/budget_alert_emails`. Set that address and
activate the `Project` cost allocation tag as its README says (step 5).

For a custom domain from the start, set the three foundation variables in `infra/foundation/main.tf`
before step 4 ([deployment.md, **Use a custom domain**](../deployment.md#day-to-day)); `app_url` below
is then `https://<your domain>` instead of the `cloudfront.net` one. The certificate must be in us-east-1
**in this account**.

**Check:**

```bash
aws ssm get-parameter --region ap-southeast-1 --name /shared-infra/apps/family-drive/access --query Parameter.Value --output text | jq .
```

prints your JSON (`jq` reports a syntax error if it isn't valid).

## Step 7. App pipeline: deploy the app

### 7.1 Create the pipeline

1. **CodePipeline → Create pipeline** (V2), named `family-drive-deploy`, execution mode **Queued**, with the
   same GitHub source, repository and branch, and the source action named **`CodeConnections`** (the default).
2. **No trigger and no approval stage:** untick **Start the pipeline on source code change** and remove
   any triggers. GitHub Actions starts it after its checks pass and you approve in the `app` environment.
3. **Deploy stage:** a **Commands** action, input artifact = Source:

   ```bash
   dnf install -y dnf-plugins-core
   dnf config-manager --add-repo https://rpm.releases.hashicorp.com/AmazonLinux/hashicorp.repo
   dnf install -y terraform-1.16.6
   bash ci/apply-app.sh
   ```

**Never add a Destroy stage to this pipeline**, not even behind a disabled transition: a queued run would
destroy the app the moment someone enables it. Destroy is its own manual pipeline (step 12).

### 7.2 Give it its permissions

The app pipeline's permissions are two **customer-managed** policies, `family-drive-app-pipeline`
(`ci/iam/app-pipeline-policy.json`: pipeline, state, SSM, S3, CloudFront, Route 53) and
`family-drive-app-pipeline-identity` (`ci/iam/app-pipeline-identity-policy.json`: read-only lookups of the
shared user pool, app client and identity pool, the app role and the permissions boundary rules). They're
managed rather than inline because IAM caps all of a role's inline policies together at 10,240 characters,
and the starter template already puts one on the role; each managed policy has its own 6,144-character
limit. The script creates or updates both, attaches them and removes the old inline `family-drive-app`
policy if there is one:

```bash
bash ci/iam/attach-app-policies.sh <app-pipeline-role>
```

Adjust the account ID and `PipelineArtifacts` as in step 4.2 first. Whenever a file in `ci/iam/` changes
later, re-run the matching command **before** pushing the change that needs it: pipelines don't update their
own roles. Keep each app policy file under 6,144 non-whitespace characters.

### 7.3 Run it

Creating the pipeline starts its first run at once. If that run fails because step 7.2 wasn't done yet,
run it again: **Actions → Deploy app → Run workflow**, target `application`, then approve. From now on a push to `main`
deploys nothing: each deploy is a **Run workflow** like this one. `ci/apply-app.sh`:
1. checks Terraform and Node; runs the web tests;
2. `terraform fmt -check`, `init` against the state bucket, `plan`, `apply` in `infra/` (it finds the shared
   user pool, the `family-drive` app client and the identity pool by name, and creates the
   `family-drive-authenticated` role trusting that identity pool);
3. writes `web/public/config.json` from the outputs, builds the SPA, uploads it and invalidates CloudFront.

**Check:** the log ends with the Terraform outputs. Note two:
- `app_url`: the app's address (`https://drive.linhwas.dev` here; `https://<id>.cloudfront.net` without a custom domain);
- `cognito_domain`: `auth.linhwas.dev` (the shared user pool's custom domain, `aws-shared-infra`'s
  `auth_domain`; it lives outside this repository, so it survives rebuilds of the app stack: [ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md), #198).

`The shared user pool "shared-infra" has no custom sign-in domain` means `aws-shared-infra` was applied
before it had `custom_domain.tf`: apply it again.

The first plan also **warns** `Sign-in won't work at <app_url>: add it to apps.family-drive.callback_origins`:
expected, step 7.4 fixes it.

**If it fails:** `Expected exactly one Cognito user pool named "shared-infra"` means `aws-shared-infra`
isn't applied (step 1); an `index(…)` error in `shared_signin.tf` means its user pool has no `family-drive`
app client. Other errors: [Troubleshooting](../deployment.md#troubleshooting).

### 7.4 Hand the role and the address to the shared sign-in

The shared identity pool gives Family Drive's users a role only once `aws-shared-infra` names it, and the
hosted sign-in sends people back only to listed addresses. In `aws-shared-infra/variables.tf`, under
`apps.family-drive`:

```hcl
family-drive = {
  callback_origins        = ["<app_url>"]   # e.g. "https://drive.linhwas.dev"
  authenticated_role_name = "family-drive-authenticated"
}
```

Merge it there and run its **Apply shared infra** workflow. Keep the CloudFront address listed while you
test it; once a custom domain serves the app, list the domain and drop the CloudFront address.

**Check:** run the app pipeline again: the callback warning is gone. Before this step, signing in fails
with `redirect_mismatch` (address not listed) or every S3 call gets AccessDenied (users get the shared
no-access role).

## Step 8. Finish Google sign-in

Google sends people back to **Cognito**, not to the site. Until Google knows Cognito's address, sign-in
fails with `Error 400: redirect_uri_mismatch`. This is `aws-shared-infra`'s README step 7; check it is done:

1. Google Cloud → **APIs & Services → Credentials** → the shared sign-in OAuth client.
2. Under **Authorized redirect URIs**, it must list exactly (from `cognito_domain`):

   ```
   https://auth.linhwas.dev/oauth2/idpresponse
   ```

   It starts with `https://`, has no trailing slash, and is the Cognito domain, not the CloudFront URL.
3. **Save** if you changed it. Google says it can take minutes to hours; usually about 5 minutes.

To double-check the domain:

```bash
aws cognito-idp describe-user-pool --region ap-southeast-1 --user-pool-id $(aws cognito-idp list-user-pools --region ap-southeast-1 --max-results 10 --query "UserPools[?Name=='shared-infra'].Id | [0]" --output text) --query UserPool.CustomDomain --output text
```

It prints `auth.linhwas.dev`. Because the name is fixed, this URI keeps working when either stack is rebuilt.

## Step 9. First sign-in check

In a private browser window, open `app_url`:

1. **Sign in with Google** as an allowlisted test user. **Check:** you land in the drive, with your
   email in the top bar and **Global/** open.
2. Upload a small file, preview it, then **Delete** it. If you have `trash`, open **Home → Deleted/**,
   select it and **Restore**. **Check:** it's back where it was.
3. Sign out, then sign in with a Google account that isn't on the allowlist (it must still be a Google
   test user). **Check:** "You don't have access to this drive."

**If it fails:**
- `redirect_uri_mismatch` (Google): click **error details** on Google's page; it shows the exact
  `redirect_uri` sent. Add that value in step 8.
- `redirect_mismatch` (Cognito): the address isn't in `callback_origins` (step 7.4).
- Google says the account can't access the app: add it as a test user (step 5).
- A generic Cognito error after Google, for everyone: the access JSON is malformed (step 6).
- AccessDenied on every file: `authenticated_role_name` isn't set yet (step 7.4).
- Everything read-only, no personal folder: `access` misses you; fix step 6, sign out and in.

The full post-deploy checklist is [deployment.md → End-to-end test checklist](../deployment.md#end-to-end-test-checklist).

## Step 10. Optional: Google Drive import

Until this is done, the drive works normally and the import says "isn't set up yet". Use the same Google
Cloud project as the sign-in client, so one consent screen and one test-user list cover both. Details and
the reasons: [google-import.md](../features/google-import.md).

1. **APIs & Services → Library:** enable the **Google Drive API** and the **Google Picker API** (not the
   Google *Photos* Picker API).
2. **Credentials → Create credentials → OAuth client ID → Web application**, named "Family Drive import".
   **Authorized JavaScript origins:** add `<app_url>` (no trailing slash); no redirect
   URIs. Don't add `http://localhost:5173`: production trusts only its own origin (#57). To use Google
   Drive import from a local dev server, see step 11. **Save.** Keep the **client ID** (no secret is used).
3. **Create credentials → API key**, then edit it:
   - **Application restrictions:** Websites, `<app_url>/*` only;
   - **API restrictions:** Restrict key → **Google Picker API** only.
   The key ends up in the public `config.json`; the restrictions are what protect it.
4. **Project number:** on the project's **Dashboard** (or **IAM & Admin → Settings**); also the digits
   before the first `-` in the OAuth client ID.
5. **Google Auth Platform → Data access:** add `https://www.googleapis.com/auth/drive.readonly`. It's a
   *restricted* scope ([ADR 0008](../adr/0008-google-drive-import-scope.md)), so the app stays in
   **Testing** with every family member as a test user. On their first import they see Google's
   "unverified app" warning.
6. Set the three values and re-run the app pipeline:

   ```bash
   aws ssm put-parameter --region ap-southeast-1 --overwrite --name /family-drive/google_client_id --value '<import client id>'
   ```

   ```bash
   aws ssm put-parameter --region ap-southeast-1 --overwrite --name /family-drive/google_api_key --value '<browser API key>'
   ```

   ```bash
   aws ssm put-parameter --region ap-southeast-1 --overwrite --name /family-drive/google_project_number --value '<project number>'
   ```

**Check:** `<app_url>/config.json` shows real `googleClientId`, `googleApiKey` and
`googleProjectNumber`; **Import from Google Drive** opens Google's consent, then the Picker.

**If it fails:** `Error 400: origin_mismatch` → item 2; Picker says "The API developer key is invalid" →
the key's website restriction (item 3).

If the CloudFront URL ever changes (app stack rebuilt), update the JavaScript origin and the key's website
restriction to the new `app_url`, and `callback_origins` in `aws-shared-infra` (step 7.4).

## Step 11. Local development against the real backend

Run the app on your machine against the deployed AWS resources. Production doesn't trust
`http://localhost:5173` (#57), so this is opt-in and temporary: `dev_origin` adds it to the files bucket
CORS rule only while it's set, and the next pipeline run (which has no `terraform.tfvars`) removes it
again. Sign-in from localhost also needs it in the shared app client's callback URLs.

1. Sign the AWS CLI in to the account with rights to apply the app stack (an admin, or the app
   pipeline's permissions).
2. Let the shared sign-in send you back to localhost: add `"http://localhost:5173"` to
   `apps.family-drive.callback_origins` in `aws-shared-infra/variables.tf` and apply that stack
   (step 7.4).
3. Trust the dev server, then build the config from the deployed outputs:

   ```bash
   cp infra/terraform.tfvars.example infra/terraform.tfvars
   ```

   Uncomment `dev_origin = "http://localhost:5173"` in `infra/terraform.tfvars` (git-ignored), then:

   ```bash
   bash ci/tf-init.sh && terraform -chdir=infra apply && bash scripts/write-config.sh
   ```

   For Google Drive import locally, also add `http://localhost:5173` to the import OAuth client's
   **Authorized JavaScript origins** and `http://localhost:5173/*` to the API key's **Websites**
   (step 10), and remove both when you're done.

4. Start the dev server:

   ```bash
   npm run dev --prefix web
   ```

5. Open `http://localhost:5173` and sign in with an allowlisted account.

**Check:** you reach the drive locally; `web/public/config.json` exists (it's git-ignored, never commit it).

**When you're done:** delete `infra/terraform.tfvars` (or comment `dev_origin` out again) and re-run the app
pipeline (or `terraform -chdir=infra apply`), so production stops trusting localhost; remove localhost from
`callback_origins` in `aws-shared-infra` and any Google `localhost` entries you added.

Before changing code, read [CLAUDE.md](../../CLAUDE.md) (commands, conventions, gotchas) and the
[Architecture Contract](../architecture/architecture-contract.md) (the checklist every PR follows).

## Step 12. The destroy pipeline (manual only)

Takes the app down without touching the files, the settings, the state or the shared sign-in. **Destroy
never goes in the deploy pipeline**, not even behind a disabled transition (#52). It's its own pipeline,
started only by `destroy.yml`.

**Creating a pipeline runs it at once**, and this one has no approval stage. So it starts with a harmless
command, and gets the real one only after that first run:

1. **Create pipeline** (V2), named `family-drive-destroy`, execution mode **Queued**, same source, with the
   source action named **`CodeConnections`** (the default).
2. **Untick "Start the pipeline on source code change"** and remove any triggers. No approval stage: the
   approval is the `destroy` GitHub Environment.
3. Add a **Destroy** stage with a **Commands** action whose only command is `echo "placeholder"`.
4. Create it, and let that first run finish (it does nothing).
5. **Edit** the pipeline and change the Commands action's commands to:

   ```bash
   dnf install -y dnf-plugins-core
   dnf config-manager --add-repo https://rpm.releases.hashicorp.com/AmazonLinux/hashicorp.repo
   dnf install -y terraform-1.16.6
   bash ci/destroy-app.sh
   ```

6. Attach the app policies to this pipeline's role, as in step 7.2: `bash ci/iam/attach-app-policies.sh <destroy-pipeline-role>`, or pass both roles in one run.

**Running it:** **Actions → Destroy app → Run workflow**, type `destroy-family-drive`, then approve. It takes
about 5–15 minutes, mostly waiting for CloudFront. While the role is gone, signed-in users get no
credentials.
**Bringing the app back:** run the app pipeline. Sign-in isn't touched, and the role comes back with the
same name, so `authenticated_role_name` still matches. Without a custom domain the CloudFront URL changes:
add the new `app_url` to `callback_origins` in `aws-shared-infra`, share it and update step 10's Google
settings. With one, the address and the Google settings stay the same.

There is deliberately **no foundation destroy pipeline**: removing the foundation deletes the family's files
and all Terraform state. It takes manual steps (back up the files, destroy the app, remove
`prevent_destroy`, `terraform destroy` in `infra/foundation`).

## Step 13. Where to go next

- **Operating it:** [deployment.md](../deployment.md): add or remove people, change access levels, recover
  files, change retention, troubleshooting, the end-to-end checklist, known gaps.
- **How it works:** [system design](../architecture/system-design.md), the [feature docs](../features/),
  the [architecture documents](../architecture/architecture-definition.md) and the [ADRs](../adr/).
- **Security:** the [security assessment](../security/assessment-2026-11.md) and its open tickets.
- **Working on it:** [CLAUDE.md](../../CLAUDE.md), tickets in GitHub issues (`ready-for-agent` /
  `ready-for-human`), the [Architecture Contract](../architecture/architecture-contract.md).
