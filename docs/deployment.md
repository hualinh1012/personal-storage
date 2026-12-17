# Operating Family Drive on AWS

Day-to-day operations, troubleshooting and the end-to-end test checklist for a running Family Drive.
**Setting it up from scratch** is a separate, step-by-step guide: [docs/guides/setup-from-scratch.md](guides/setup-from-scratch.md).

- **Account:** `160767496912`
- **Region:** `ap-southeast-1` (Singapore)
- **Project prefix:** `family-drive`
- **Sign-in:** shared with other products, from the separate repository `aws-shared-infra` (checked out,
  git-ignored, at `aws-shared-infra/`; its README says how to run it), in the same account
  ([ADR 0023](adr/0023-sign-in-moves-to-aws-shared-infra.md)). Family Drive used to run in account
  `084519186805`; it stays up until the switch (#198), but this code refuses to deploy to it.

## How it fits together

There are two Terraform stacks and three pipelines here, plus the shared sign-in.

| Stack | Folder | Holds | Lifetime |
|---|---|---|---|
| **Foundation** | `infra/foundation/` | Terraform state bucket, files bucket (the family's files), SSM parameters (Drive import, Deleted retention, custom domain), the app roles' permissions boundary | **Retained.** Every resource has `prevent_destroy`. |
| **App** | `infra/` | The authenticated role and its S3 policy, CloudFront, web bucket, files bucket CORS rule | **Disposable.** Can be destroyed and recreated. |
| **Shared sign-in** | `aws-shared-infra` (other repository) | User pool with Google sign-in, Family Drive's app client, allowlist Lambdas, identity pool, the allowlist and access levels in SSM, the GitHub OIDC provider, the cost budgets | Its own pipelines; see its README. |

| Pipeline | Runs | Started by (GitHub Actions) |
|---|---|---|
| Foundation | `infra/foundation/bootstrap.sh` | `deploy.yml`, by hand only (target `foundation` or `foundation-then-application`), after approval in the `foundation` environment |
| App deploy | `ci/apply-app.sh` | `deploy.yml`, by hand only (target `application` or `foundation-then-application`), after approval in `app` (and after the foundation, if it ran) |
| App destroy | `ci/destroy-app.sh` | `destroy.yml`, by hand only: typed confirmation, then approval in `destroy` |

**Releasing:** open a pull request from `develop` into `main`, merge it with a **merge commit** (never a
squash, so the branches don't drift apart), then run the pipelines below on `main`. Nothing else lands on
`main`. Factory tickets wait in `awaiting-deploy` until then; L10 checks the run on `main` afterwards.

A push or merge to `main` deploys nothing. No pipeline starts on a push by itself or has an approval stage: GitHub Actions starts them at the
commit its checks passed, signed in with OIDC ([ADR 0017](adr/0017-github-actions-starts-codepipeline-with-oidc.md)).
Approve a waiting run under **Actions → the run → Review deployments**.

**Moving an existing deployment to this setup** (#92): run `bash ci/github-triggers-wizard.sh` from the
repository root, with the AWS CLI signed in as an administrator and `gh` as the repository owner. It walks
through every step in order (trigger roles, repository variables, environments, the destroy pipeline,
stripping the old pipelines, the first deploy), runs what it can, and checks the console changes.

**"Run the app pipeline"** (used throughout this page) means **Actions → Deploy app → Run workflow**, target
`application`, then approve. **"Run the foundation pipeline"** is the same with target `foundation`;
`foundation-then-application` runs both in order. To roll back, give an older commit of `main` as `ref`.

Both stacks keep their state in `s3://family-drive-tfstate-160767496912`:
- the foundation at `foundation/terraform.tfstate`;
- the app at `family-drive/terraform.tfstate`.

Order matters: **`aws-shared-infra` (both its stacks) and the foundation must exist before the app
pipeline runs.** If `aws-shared-infra`'s root stack is destroyed and re-applied, its pools get new IDs:
run the app pipeline again so `config.json` and the role's trust follow.

## This deployment

Set up by following the [setup guide](guides/setup-from-scratch.md). Values specific to this account:

| | |
|---|---|
| Account | `160767496912` (both Terraform providers refuse any other: `allowed_account_ids`) |
| Pipeline roles | The service role CodePipeline created for each pipeline in this account (pipeline **Settings → Service role**) |
| GitHub trigger roles | `family-drive-gh-foundation`, `family-drive-gh-deploy`, `family-drive-gh-destroy` (`ci/iam/github-trigger-roles.sh`) |
| GitHub repository variables | `AWS_ACCOUNT_ID`, `FOUNDATION_PIPELINE`, `DEPLOY_PIPELINE`, `DESTROY_PIPELINE` (the pipelines' names in the console); optional `SOURCE_ACTION` (the pipelines' source action name, default `CodeConnections`) |
| Cognito domain | `auth.linhwas.dev` (the shared pool's custom domain, from `aws-shared-infra`) |
| App client | `family-drive`, in the user pool `shared-infra`; callback origins in `aws-shared-infra` (`apps.family-drive.callback_origins`) |
| Files bucket | `family-drive-files-160767496912` |
| Custom domain | `drive.linhwas.dev` (#198). Certificate in us-east-1 in this account; DNS in the `linhwas.dev` hosted zone in this account (the domain is registered with Route 53 and points at this zone's name servers). The ACM validation CNAME stays in the zone so renewal keeps working. Set in `infra/foundation/main.tf`; a value set only in SSM is reset on the next foundation run |

**Required controls on production** (#52, #92). These are what stops an unreviewed change reaching AWS.
Keep them in place:

| Control | Setting |
|---|---|
| `main` and `develop` rulesets | Pull request required (0 approvals: single maintainer), force pushes and deletion blocked |
| GitHub Environments `foundation`, `app`, `destroy` | Required reviewer: the owner only ("Prevent self-review" off); deployment branches: `main` only |
| Trigger roles | OIDC only, no AWS key in GitHub. Each role trusts one environment and can start only its own pipeline |
| CodePipelines | No push trigger, no approval stage, execution mode `QUEUED` |
| Destroy | Only in the separate destroy pipeline, started by `destroy.yml`; never a stage of the deploy pipeline |
| Fork pull requests | Settings → Actions → General: approval required for workflows from outside contributors. `ci.yml` has no AWS access either way |
| AWS Connector GitHub App | Installed for **all** repositories (owner's choice: the connection is used elsewhere). Scoping it to this repository would be stricter. |

## Day-to-day

**Add or remove a family member:**
1. Edit `/shared-infra/apps/family-drive/allowed_emails` in SSM (comma-separated). No pipeline run is
   needed: the shared triggers read it at every sign-in and token refresh.
2. While the OAuth consent screen of the shared sign-in client is in **Testing**, also add or remove them
   under **Google Auth Platform → Audience → Test users** (and on the Drive import client's consent screen,
   if that is a separate Google project). Google blocks sign-in for anyone not listed.

A removed person loses access within about **2 hours**: ID and access tokens are set to last 60 minutes, and the AWS credentials obtained with them up to another hour. Every token refresh re-checks the allowlist. To cut them off sooner, also delete their user in the shared Cognito user pool (`shared-infra`; that also signs them out of every other product on it).

When adding someone, also give them an entry in `/shared-infra/apps/family-drive/access` if they need more than read-only ([setup step 6](guides/setup-from-scratch.md#step-6-set-the-settings-in-ssm)); when removing them, drop their entry too.

**Change someone's access level:** edit `/shared-infra/apps/family-drive/access` ([setup step 6](guides/setup-from-scratch.md#step-6-set-the-settings-in-ssm)). It takes effect at their next token refresh, within about 2 hours, or at once when they sign out and back in. **Nothing checks the value before it's used:** a malformed one stops every Family Drive sign-in until it's fixed. Write it to a file, check it with `jq . access.json`, then `aws ssm put-parameter --region ap-southeast-1 --overwrite --name /shared-infra/apps/family-drive/access --value file://access.json`, and sign in once to confirm.

**Count active family members:** each token issue writes one line `{"event":"token","app":"family-drive","email":"…","source":"…"}` to `/aws/lambda/shared-infra-pre-token-generation` (ADR 0019). That log group is shared by every product on the pool, so filter on the app. It keeps **90 days**, so the query covers at most about three months. In CloudWatch, `ap-southeast-1`, open **Logs Insights**, select that log group, set the time range to the month, and run:

```
filter @message like /"event":"token"/ and @message like /"app":"family-drive"/
| parse @message /"email":"(?<email>[^"]+)"/
| stats count_distinct(email) as active_members
```

Brief measure M3 needs at least 2. For who was active, use `... | stats count(*) as token_issues by email` instead.

**Recover a deleted file:** Delete in the app moves files to the **Deleted** folder. Someone with `trash` opens Home → `Deleted/`, selects the file and uses **Restore** in the ⋮ menu. Files there stay until someone deletes them permanently or empties Deleted, or for **30 days**, after which S3 removes them with every version (ADR 0012).

**Change how long Deleted keeps files:** edit `deleted_retention_days` in `infra/foundation/main.tf`, merge, then **Run workflow** on `main` with target `foundation-then-application`. Approve the foundation, then the app: the app runs after the foundation, so the note in `Deleted/` shows the new number. A shorter value also applies to files already there.

**Use a custom domain** ([ADR 0014](adr/0014-custom-domain-as-foundation-variables.md)). Do these steps in order:
1. Issue an ACM certificate in **us-east-1** (CloudFront's region), in this account, that covers the domain, for example `drive.example.com`. Validate it with DNS in Route 53. Its status must be **Issued**.
2. Add `https://<domain>` to `apps.family-drive.callback_origins` in `aws-shared-infra` and apply that stack, so sign-in will work at the new address. Keep the CloudFront address there until the switch is done.
3. In `infra/foundation/main.tf`, set the defaults of `custom_domain` (e.g. `drive.example.com`), `certificate_arn` (`arn:aws:acm:us-east-1:<account>:certificate/<id>`) and `hosted_zone_id` (from **Route 53 → Hosted zones**, the zone holding the name, in this account). Commit and merge, then **Run workflow** on `main` with target `foundation-then-application` and approve the foundation: it writes them to SSM.
4. Approve the app, which starts once the foundation has finished. It adds the domain to CloudFront, creates the `A`/`AAAA` alias records, and moves CORS and `config.json` to `https://<domain>`. CloudFront takes 5–15 minutes to deploy. From then on, the app runs at the new address.
5. Google: add `https://<domain>` to the Drive import OAuth client's **Authorized JavaScript origins**, and `https://<domain>/*` to the API key's website restriction. Then remove the old `https://<id>.cloudfront.net` entries there and from `callback_origins` in `aws-shared-infra`.
6. Share the new address. Anyone with the app on their home screen re-adds it once from the new address.

To go back to the CloudFront address, set all three variables back to `""` and deploy the same way (and make sure the CloudFront address is in `callback_origins`). A partial set stops the app plan.

**Recover an overwritten file, or one deleted outside the app (within 30 days):**
```bash
aws s3api list-object-versions --bucket family-drive-files-160767496912 --prefix "Global/<path>"
```
- **Deleted file:** delete its *delete marker* (the newest version, marked `IsLatest` in the `DeleteMarkers` list).
- **Overwritten file:** copy the older version back over it.
- **Deleted permanently or emptied from Deleted:** every version under `Deleted/` is gone and can't be recovered.

**Cost alert:** the budgets live in `aws-shared-infra`'s foundation (`foundation/budget.tf`), not here: an account-wide monthly budget and a `family-drive` budget (about $2, ADR 0018) filtered on the `Project` tag. They email the addresses in `/shared-infra/budget_alert_emails`. The `family-drive` budget sees costs only once `Project` is an active cost allocation tag (**Billing → Cost allocation tags**). Sign-in's own costs are tagged `shared-infra`. To change the amount or the addresses, follow `aws-shared-infra`'s README. Check with `aws budgets describe-budgets --account-id 160767496912`.

**Storage cost:** files under `Global/` and `Personal/` move to S3 Intelligent-Tiering within a day or two of being uploaded, and to cheaper tiers when nobody opens them for 30 days. Only the tiers that open instantly are used (ADR 0013). Don't turn on Intelligent-Tiering's archive tiers or switch to a Glacier class: downloads, previews, Move and Delete would fail on archived files.

**Check the permissions boundary (#53)** after re-attaching the app pipeline policies, with the IAM policy
simulator. Creating a `family-drive-*` role without the boundary must be denied, and with it allowed:

```bash
aws iam simulate-custom-policy --policy-input-list file://ci/iam/app-pipeline-identity-policy.json --action-names iam:CreateRole iam:PutRolePolicy --resource-arns arn:aws:iam::160767496912:role/family-drive-x --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text
```

```bash
aws iam simulate-custom-policy --policy-input-list file://ci/iam/app-pipeline-identity-policy.json --action-names iam:CreateRole iam:PutRolePolicy --resource-arns arn:aws:iam::160767496912:role/family-drive-x --context-entries ContextKeyName=iam:PermissionsBoundary,ContextKeyValues=arn:aws:iam::160767496912:policy/family-drive-boundary,ContextKeyType=string --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text
```

The first prints `implicitDeny` for both actions, the second `allowed`. In the console,
`family-drive-authenticated` shows **Permissions boundary: family-drive-boundary**.

**Turn on the Content Security Policy (#55):** it ships as `Content-Security-Policy-Report-Only`, so
browsers only log what it would block. Go through the end-to-end checklist below with the browser's
console open (desktop Chrome, and once on a phone), on the deployed site. Messages starting with
`[Report Only] Refused to …` name the blocked URL and directive. Add any legitimate host to `local.csp`
in `infra/web.tf`; when a full run shows none, set `csp_enforce` to `true` in `infra/variables.tf`,
merge, then **Run workflow** on `main` with target `application`. If something breaks after that, set it
back to `false` and deploy the same way.

**Change the foundation:** edit `infra/foundation/`, merge, then **Run workflow** on `main` with target
`foundation-then-application` (or `foundation` alone). `deploy.yml` asks to approve the foundation, then the app.

**Take the app down:** **Actions → Destroy app → Run workflow**, type `destroy-family-drive`, then approve.
The files, settings, state and the shared sign-in stay. Bring it back by running the app pipeline.

**When a pipeline is renamed or recreated:** set its name in the matching GitHub repository variable, and
re-run `ci/iam/github-trigger-roles.sh` with the same name (see the script's header).

**When a policy in `ci/iam/` changes:** re-run its command **before** pushing the change that needs it: `aws iam put-role-policy` or `attach-app-policies.sh` for the pipeline roles ([setup steps 4.2 and 7.2](guides/setup-from-scratch.md#42-give-the-pipeline-its-permissions)), `github-trigger-roles.sh` for the GitHub trigger roles. Nothing updates its own role.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Terraform initialized in an empty directory` | Commands run Terraform at the repo root | Use the commands above. The scripts run Terraform in the right folder. |
| `S3 bucket "family-drive-tfstate-…" does not exist` | App pipeline ran before the foundation | Run the foundation pipeline first. |
| App plan fails: `reading SSM Parameter (/family-drive/deleted_retention_days)` … not found | The foundation hasn't been applied since auto-empty was added (ADR 0012) | Run the foundation pipeline, then the app pipeline. |
| `AccessDenied … ssm:GetParameter` / `s3:CreateBucket` / … | Policy not attached to the role the action runs as | Attach the matching file from `ci/iam/`. |
| App plan stops: `Expected exactly one Cognito user pool named "shared-infra"…` | `aws-shared-infra` hasn't been applied in this account | Apply it (its README), then re-run the app pipeline. |
| App plan stops in `infra/shared_signin.tf`: `Invalid function argument` from `index(…)`, or no identity pool `shared-infra` | The shared user pool has no app client named `family-drive`, or the shared root stack is half-applied | Add `family-drive` to `apps` in `aws-shared-infra` (foundation and root) and apply it. |
| App plan warns: `Sign-in won't work at https://…: add it to apps.family-drive.callback_origins` | The app's address isn't one of the shared app client's callback URLs | Add it in `aws-shared-infra/variables.tf` and apply that stack. The app deploys anyway; sign-in there fails with `redirect_mismatch` until then. |
| Nobody can sign in to Family Drive (generic Cognito error after Google, not the access-denied page); `/aws/lambda/shared-infra-pre-token-generation` shows `access levels are not valid JSON` or `access for …` | `/shared-infra/apps/family-drive/access` is malformed. Nothing checks it before it's used | Fix the value ([setup step 6](guides/setup-from-scratch.md#step-6-set-the-settings-in-ssm)); check the JSON with `jq . access.json`. It applies at the next sign-in, no deploy. |
| Everyone signs in but gets AccessDenied on every S3 call | `authenticated_role_name` for `family-drive` isn't set in `aws-shared-infra`, so they get `shared-infra-authenticated-no-access`; or the shared pool was recreated and the role still trusts the old identity pool | Set it and apply `aws-shared-infra`; re-run the app pipeline. |
| Everyone suddenly read-only, no personal folders | `access` is `{}` or misses them | Set `access` ([setup step 6](guides/setup-from-scratch.md#step-6-set-the-settings-in-ssm)), then sign out and back in. |
| A person can't upload or delete in the shared drive, or has no personal folder on Home | That's their access level in `access` | Change it (Day-to-day). |
| Nobody sees `Deleted/` on Home | No one has `"trash": true` in `access`, or they haven't signed in again since | Set it ([setup step 6](guides/setup-from-scratch.md#step-6-set-the-settings-in-ssm)), sign out and back in. |
| Delete fails with "Couldn't move it to Deleted (AccessDenied…)" | The app stack wasn't re-applied after this change (no `Deleted/` statements), or `trash` is missing from `principal_tags` in `aws-shared-infra` | Re-run the app pipeline; check the shared tag mapping. |
| Restore says the file "was in <email>'s personal folder, which only they can write to" | Trash managers can't write into other people's personal folders | Give that person `trash` for a moment, or move it back in the console (strip ` (deleted …)` from the name). |
| Stage fails but the action "Didn't run" | The action couldn't start: missing log or artifact permissions, or wrong input artifact | Check the stage error. The `CommandsActionLogs` and `PipelineArtifacts` statements cover the usual cases. |
| Deploy job fails at "Configure AWS credentials": `The web identity token provided could not be validated` | AWS doesn't trust GitHub's tokens: no OIDC provider for `token.actions.githubusercontent.com` in the account, or its audiences lack `sts.amazonaws.com` | The provider belongs to `aws-shared-infra`'s foundation: apply that first. (`github-trigger-roles.sh` reuses it, and creates one only if it's missing.) |
| Deploy job fails at "Configure AWS credentials": `Not authorized to perform sts:AssumeRoleWithWebIdentity` | The role's trust doesn't match the token's subject: trust written as `repo:owner/name:…` while the repository sends immutable subjects (`repo:owner@id/name@id:…`), the environment name differs, the repository was renamed or transferred, or the role doesn't exist yet | Re-run `bash ci/iam/github-trigger-roles.sh` with `gh` signed in: it reads the subject prefix from GitHub (`REPO=owner/name` if the repository moved). Check the environment names (`foundation`, `app`, `destroy`). |
| Deploy job fails at "Configure AWS credentials": role ARN `arn:aws:iam:::role/…` | The repository variable `AWS_ACCOUNT_ID` isn't set | Set it under **Settings → Secrets and variables → Actions → Variables**. |
| `AccessDenied … codepipeline:StartPipelineExecution` | The pipeline's name differs from the one the role was made for | Set `FOUNDATION_PIPELINE` / `DEPLOY_PIPELINE` / `DESTROY_PIPELINE` to the console names and re-run `github-trigger-roles.sh` with the same names. |
| `start-pipeline-execution`: `ValidationException` … `The action name provided in the source revision is not valid` | The pipeline's source action isn't named `CodeConnections` (the console's default) | Set the repository variable `SOURCE_ACTION` to the source action's name (the box in the pipeline's first stage), or rename the action to `CodeConnections`. All three pipelines must use the same name. |
| `get-pipeline-execution`: `PipelineExecutionNotFoundException` right after `Started …`, though the run is going in AWS | CodePipeline hadn't made the new run visible yet; `ci/start-pipeline.sh` from before this fix failed on the first poll | Fixed: the script retries "not found" for `NOT_FOUND_GRACE_SECONDS` (120). The AWS run went on regardless: check it at the printed link, or re-run the workflow. |
| Destroy fails at `terraform init`: `Unable to access object "family-drive/terraform.tfstate"` … `HeadObject` … `403 Forbidden` | The destroy pipeline's role doesn't have the app policies (the console gives it its own role) | Attach them: `bash ci/iam/attach-app-policies.sh <destroy-pipeline-role>` ([setup step 12](guides/setup-from-scratch.md#step-12-the-destroy-pipeline-manual-only), item 6). The role is the last part of `aws codepipeline get-pipeline --name <pipeline> --query pipeline.roleArn`. |
| Deploy app run waits forever at "Waiting for review" | Nobody approved the environment | **Actions → the run → Review deployments → Approve**. A newer run waits behind it (concurrency group `aws-app`): approve or reject the older run first. |
| The pipeline started on a push by itself, as well as from GitHub | Its push trigger is still on | Remove the trigger in the pipeline's settings (setup guide step 4.1 / 7.1). |
| AccessDenied on `cognito-idp:ListUserPools`, `DescribeUserPoolClient`, `cognito-identity:DescribeIdentityPool` or another Cognito read | The app pipeline role has the policies from before the shared sign-in | Re-attach the app policies (`bash ci/iam/attach-app-policies.sh <app-pipeline-role>`). |
| AccessDenied opening your own personal folder | The shared identity pool's principal tag mapping lacks `email` or `personal` (`principal_tags` in `aws-shared-infra`), or the account's email has capitals in its claim | Fix the mapping there and apply it; check the `email` claim in the ID token is lower case (ADR 0009). |
| Signing in on `http://localhost:5173` fails with `redirect_mismatch`, or the drive shows CORS errors there | Production doesn't trust localhost (#57) | Add it to `callback_origins` in `aws-shared-infra` and apply that; set `dev_origin` and apply from your machine ([setup step 11](guides/setup-from-scratch.md#step-11-local-development-against-the-real-backend)). |
| Signing in at the app's address fails with `redirect_mismatch` | The address isn't in `apps.family-drive.callback_origins` (the app plan warns about it) | Add it in `aws-shared-infra` and apply that stack. |
| `AccessDenied` on a `cloudfront:` action for a distribution that exists | The app pipeline only changes distributions tagged `Project = family-drive` (#58) | Tag it `Project = family-drive` in the console (Terraform's `default_tags` set it on everything it creates), or re-attach the current `ci/iam/app-pipeline-policy.json`. |
| App plan or apply fails on a role with `NoSuchEntity` / `policy/family-drive-boundary` | The foundation hasn't created the boundary yet (#53) | Run the foundation pipeline (with `ci/iam/foundation-pipeline-policy.json` re-attached), then the app pipeline. |
| `AccessDenied … iam:CreateRole` / `iam:PutRolePolicy` on a `family-drive-*` role | The role doesn't set `permissions_boundary = local.permissions_boundary`, or the policy attached to the pipeline role is older than the code | Set the boundary on the role; re-attach the current `ci/iam/app-pipeline-policy.json`. |
| Attaching the app pipeline policy fails: `Your policy exceeds the non-whitespace character limit of 10240` | The old single inline policy plus the starter template's inline policy exceed IAM's inline limit for one role | Use the two managed policies: `bash ci/iam/attach-app-policies.sh <app-pipeline-role>` (it also removes the old inline one). |
| A permission added to an app role has no effect (AccessDenied in the app) | The boundary `family-drive-boundary` doesn't allow it (#53) | Widen `infra/foundation/boundary.tf`, run the foundation pipeline, then the app pipeline. |
| `Node >= 24.15 (24.x) or >= 26 required` | The Commands image has an older Node, or 25.x (25 is rejected, as jsdom 31 does not cover it) | Install Node 24.15+ or 26 in the commands before running the script, e.g. `npm install -g n && n 24 && hash -r`. |
| Google shows `redirect_uri_mismatch` | [Setup step 8](guides/setup-from-scratch.md#step-8-finish-google-sign-in) not done on the shared sign-in client | Add `https://auth.linhwas.dev/oauth2/idpresponse` to the client in `/shared-infra/google_client_id` ([setup step 8](guides/setup-from-scratch.md#step-8-finish-google-sign-in)). Google's error details page shows the exact URI it received. |
| Google says the account can't access the app (consent screen in Testing) | The account isn't a test user | Add it under **Test users** ([setup step 5](guides/setup-from-scratch.md#step-5-google-oauth-client-and-consent-screen); publishing isn't an option once Google Drive import is set up). |
| Import from Google Drive: `Error 400: origin_mismatch` | The site isn't an **Authorized JavaScript origin** on the OAuth client | Add the app's address (`app_url`, e.g. `https://drive.linhwas.dev`) exactly, no trailing slash ([setup step 10](guides/setup-from-scratch.md#step-10-optional-google-drive-import)). |
| Import from Google Drive: Picker says "The API developer key is invalid" | The API key's website restriction doesn't include the site (Picker reports it as an invalid key) | Add the app's address (`app_url`) followed by `/*` to the key's **Websites** restriction ([setup step 10](guides/setup-from-scratch.md#step-10-optional-google-drive-import)). |
| Import from Google Drive says "isn't set up yet" | One of the Google SSM values (`/family-drive/google_client_id`, `google_api_key`, `google_project_number`) is still `CHANGE_ME`, or the app pipeline hasn't run since they were set | Set them and re-run the app pipeline ([setup step 10](guides/setup-from-scratch.md#step-10-optional-google-drive-import)). |

## Using the drive

- The drive shows only what's under the **`Global/`** prefix of `family-drive-files-160767496912` (the shared drive, opened by default), for people who have one their own **`Personal/<email>/`** folder, for people with `archive` the **`Archived/`** folder, and for trash managers the **`Deleted/`** folder. Click **Home** in the path to switch between them. Those are the only places signed-in users can read or write. Files uploaded elsewhere in the bucket (for example the root) won't appear: move them under `Global/`.
- **Access levels** (SSM `/shared-infra/apps/family-drive/access`, ADR 0010): with read-only access to the shared drive, Upload, Import, Create folder, Delete and Move are hidden there, and S3 refuses them anyway. A personal folder is always fully writable by its owner.
- **Personal folders** are private in the app: only their owner can open them, enforced by IAM (ADR 0009). The account owner still sees them in the S3 console. The folder name is the email in lower case; to give someone files privately, upload them to `Personal/<their email>/` in the console. When someone leaves the allowlist their folder stays in S3, unreachable from the app; delete it in the console if it's no longer needed (versioning keeps deleted files for 30 days).
- The file browser (Storage Browser) lists, uploads (including large files and folders), creates folders, downloads, copies and deletes. Everyone on the allowlist shares the same files; those with write access can delete them; overwritten files can be recovered for 30 days (see Day-to-day).
- **Delete** never removes a file straight away: it moves it (or every file in a folder) to the **Deleted** folder, keeping its path and adding ` (deleted <date time> <code>)` to the name (ADR 0011). Only people with `trash` see `Deleted/` on Home; there the ⋮ menu offers **Restore** (back where it was, never over a file that's there now), **Delete permanently** (gone with every version, can't be undone) and **Empty Deleted**. Each asks to confirm. Files over 5 GB can't be deleted from the app (S3's single-copy limit, as for Move).
- **Archive** (in the ⋮ menu, for people with `archive`) moves files to the **Archived** folder, at the same path, in S3 Glacier Deep Archive (ADR 0022, 0024). Everyone with `archive` sees all of `Archived/`, including files archived from personal folders. An archived file can't be opened until someone **Retrieves** it (up to 48 hours, then downloadable for 7 days). **Unarchive** puts a retrieved file back where it was, for people who can write there. See [archived-folder.md](features/archived-folder.md).
- Click a file name to preview it in a panel beside the list: photos, videos (streamed), text files, Markdown (`.md`, shown formatted, including tables and checklists; raw HTML in the file is ignored and images appear as links) and PDFs (page by page, with Previous/Next; the PDF viewer loads the first time a PDF is opened). Other types show a download button. Files over **50 MB** aren't previewed (any type): the panel says "File is too big to preview" and offers the download.
- **Move** (in the ⋮ menu, with files selected) moves files to another folder: pick the destination like Copy (click `Global` in the destination path to go up), then Move. A file is never overwritten: if the destination already has a file with that name, that file isn't moved. The original is deleted only after the copy succeeds. Failed files are listed with the reason. Folders can't be moved yet.
- **Edit** (in the ⋮ menu, with one `.txt` file up to 1 MB selected, where you have write access) opens the file in a plain-text editor; **Save** writes it back. The last save wins: if two people edit the same file, the later save replaces the earlier one, which stays recoverable as an older version for 30 days (see Day-to-day). Files must be UTF-8; the file's line endings are kept.
- **On a phone**, the drive can be added to the home screen and then opens full-screen like an app. Android (Chrome): ⋮ → **Add to Home screen** / **Install app**. iPhone (Safari): Share → **Add to Home Screen**. It still needs the internet; nothing is stored offline.
- Both foundation buckets refuse any request that isn't over HTTPS.

## Local development

Running the app locally against the deployed backend is [setup step 11](guides/setup-from-scratch.md#step-11-local-development-against-the-real-backend).

Tests: `npm test --prefix web`. The sign-in triggers' tests are in `aws-shared-infra` (`npm --prefix functions/cognito-triggers test`).

**Preview playground (no AWS needed):** with `npm run dev --prefix web` running, open `http://localhost:5173/playground.html`. It renders this app's own preview viewers (Markdown, PDF) and the too-big message with sample files. It's dev-only and not in the production build. `playground.html?view=drive` shows the real drive screen with sample folders and files, for checking layout; previews there show an error because there is no real S3. Add `&access=read`, `&access=read%2Bpersonal`, `&access=write` or `&access=write%2Bpersonal%2Btrash%2Barchive` to preview another access level (default: everything, including the Deleted and Archived folders). Move, Delete, Restore, Delete permanently, Empty Deleted, Archive, Retrieve, Unarchive (the Archived folder has sample files in each state; a retrieval finishes after a few seconds), Edit (`linh/shopping list.txt`) and Import from Google Drive (fake Google) all work there on one in-memory drive, so each sees the others' changes; a reload resets it.

## End-to-end test checklist

Run after a deploy, ideally in a private window.

- [ ] An allowlisted Google account signs in and lands in the drive, with its email in the account menu (top right).
- [ ] A Google account not on the list sees "You don't have access to this drive." and can sign out.
- [ ] A file placed under `Global/` in S3 shows up in the list (name, last modified, size).
- [ ] Upload a small file and a large one (over 100 MB); both appear when done.
- [ ] Create folder `Tết 2026`, upload `ảnh gia đình.jpg` into it, then download it and check it opens.
- [ ] Preview a photo, an iPhone HEIC photo in Chrome or on Android (a short "Converting photo", then the photo), a video, a `.txt` file, a `.md` file (formatted headings/lists) and a multi-page PDF (Previous/Next work); a `.docx` shows no preview but can be downloaded.
- [ ] On a real phone (iOS Safari and Android Chrome), open a photo in a folder with several files: swiping left and right moves to the next and previous file ("X of N" updates), and the first and last file only bounce back. A short or vertical swipe, a pinch-zoom, and panning a zoomed photo don't change file; the video seek bar works; a swipe on a PDF changes file, not page. iOS's edge back-swipe doesn't also move a file.
- [ ] Click a file over 50 MB (e.g. a video): the panel says "File is too big to preview" and the download button works.
- [ ] With the browser console open: no `Refused to …` CSP messages (`[Report Only]` while `csp_enforce` is off) during sign-in, browsing, upload, download, every preview type (including a PDF and a converted HEIC photo), Edit, and Import from Google Drive (sign-in popup and Picker). The response headers include `Content-Security-Policy` (or `-Report-Only`) and `Permissions-Policy`.
- [ ] Copy a file, then delete the copy.
- [ ] Move two files into another folder; they disappear from the old folder and appear in the new one. Move one back onto a same-named file: it's refused with "already exists" and both stay.
- [ ] Select one `.txt` file and choose **Edit** in the ⋮ menu: it opens with its text (Vietnamese characters intact). Change a line and **Save**: "Saved." shows, **Back** returns to the folder with the new size, and the preview shows the change. Edit is disabled with two files or a non-`.txt` file selected, and missing in a read-only `Global/` and in `Deleted/`.
- [ ] **Deleted folder**, signed in as someone with `trash`:
  - Delete a file and a folder in `Global/`: they disappear, and appear under Home → `Deleted/Global/…` with ` (deleted …)` in each file's name. The ⋮ menu in `Global/` has no other delete.
  - In `Deleted/` the ⋮ menu offers only Download, Restore, Delete permanently and Empty Deleted.
  - Restore the file: it's back where it was and gone from `Deleted/`. Delete it again, put a file with the same name in its place, and Restore: it's refused with "already at".
  - Delete permanently a file in `Deleted/`: `aws s3api list-object-versions --bucket family-drive-files-160767496912 --prefix "Deleted/"` no longer lists any version of it.
  - Empty Deleted: `Deleted/` is empty, and so is that listing.
  - Delete a file in your personal folder: it lands in `Deleted/Personal/<your email>/`.
  - `Deleted/` shows "Files here are removed for good 30 days after they were deleted." above the list; `Global/` and your personal folder don't.
  - `aws s3api get-bucket-lifecycle-configuration --bucket family-drive-files-160767496912` lists `expire-deleted-folder` (30 days, noncurrent 1 day) and `remove-deleted-folder-delete-markers`, both with prefix `Deleted/`.
- [ ] **Intelligent-Tiering** (ADR 0013):
  - The same lifecycle listing has `intelligent-tiering-global` and `intelligent-tiering-personal` (transition to `INTELLIGENT_TIERING` at 0 days, prefixes `Global/` and `Personal/`), and nothing transitions `Deleted/`.
  - `aws s3api list-bucket-intelligent-tiering-configurations --bucket family-drive-files-160767496912` lists none: no archive tiers.
  - A day or two after the foundation apply, `aws s3api head-object --bucket family-drive-files-160767496912 --key "Global/<a file over 128 KB>"` shows `"StorageClass": "INTELLIGENT_TIERING"`. Download, preview, Move and Copy that file; all work as before.
- [ ] **Archived folder** (ADR 0022, 0024; apply `aws-shared-infra` and the foundation before the app stack), signed in as someone with `write` + personal + `archive`:
  - Home lists `Archived/`; opening it lists what S3 holds there (`Global/`, and `Personal/` with every person's archived files), with the note about retrieval time above the list.
  - Archive a file from your personal folder: the confirmation warns that everyone who can open Archived will see it. Signed in as another person with `archive`, it shows under `Archived/Personal/<your email>/`, where they can Retrieve it but Unarchive doesn't show.
  - Archive a small file and a folder in `Global/` (confirm first): they disappear and appear under `Archived/Global/…` at the same path, with the status **Archived**. `aws s3api head-object --bucket family-drive-files-160767496912 --key "Archived/Global/<file>"` shows `"StorageClass": "DEEP_ARCHIVE"`.
  - Archive a file whose name is already in `Archived/` at that path: it's refused with "already archived" and nothing moves.
  - The archived file can't be opened or downloaded, and Unarchive is refused with "Retrieve it first".
  - Retrieve it (confirm first): the status becomes **Retrieving…**; `head-object` shows `"Restore": "ongoing-request=\"true\""`. Up to 48 hours later it shows **Available until …**, and it opens and downloads.
  - Unarchive it: it's back in `Global/` and gone from `Archived/`; `aws s3api list-object-versions --bucket family-drive-files-160767496912 --prefix "Archived/Global/<file>"` lists a delete marker as the latest version and the archived copy as noncurrent: it expires after 30 days.
  - The lifecycle listing has `deep-archive-archived-folder` (transition to `DEEP_ARCHIVE` at 0 days, prefix `Archived/`), and `expire-noncurrent-versions` (whole bucket, noncurrent 30 days, with `ExpiredObjectDeleteMarker`).
  - Signed in as someone with `read` and `archive` only: all of `Archived/` lists, with Download as the only action.
  - Signed in as someone without `archive`: Home doesn't list `Archived/`, Archive doesn't show, and a direct `list` of `Archived/` fails with AccessDenied.
- [ ] Signed in as someone with write access but no `trash`: Delete still works, Home doesn't list `Deleted/`, and a direct list of `Deleted/` (e.g. `list` from `aws-amplify/storage` in the console) fails with AccessDenied.
- [ ] **Home** lists `Global/`, `Personal/<your email>/` (and `Archived/` with `archive`, `Deleted/` with `trash`), nothing else. In your personal folder, upload, preview, download, move a file into a subfolder and delete it.
- [ ] Signed in as A, a direct request for B's folder is denied: in the browser console on the drive, a list of `Personal/<B's email>/` (e.g. with the `list` API from `aws-amplify/storage`) fails with AccessDenied. Or check the role with the IAM policy simulator, setting the `aws:PrincipalTag/email` context key.
- [ ] Import from Google Drive while your personal folder is open: the files land there.
- [ ] **Access levels**, with `access` set to A = `write` + personal, B = `read`, C = `read` + personal:
  - A sees Upload, Import, and Create folder/Delete/Move in the ⋮ menu in `Global/`, and has a personal folder.
  - B's sidebar lists only **Shared drive**; there is no **+ New** and the ⋮ menu offers only Download.
  - C sees the same read-only `Global/`, but in `Personal/<C's email>/` can upload, move and delete.
  - Signed in as B or C, a direct upload or delete under `Global/` (e.g. `uploadData`/`remove` from `aws-amplify/storage` in the console) fails with AccessDenied; as B, so does listing `Personal/<B's email>/`. Or check with the IAM policy simulator, setting `aws:PrincipalTag/global_access` and `aws:PrincipalTag/personal`.
  - An allowlisted email with no entry behaves like B.
  - Change B to `write` in SSM, sign B out and in: B can now upload in `Global/` (no pipeline run needed).
- [ ] Sign out returns to the landing page.
- [ ] On an Android phone and an iPhone, add the drive to the home screen: the icon is the blue folder, it opens without the browser bar, and Google sign-in comes back into the app (not a browser tab) and lands in the drive.
- [ ] Remove an email from `/shared-infra/apps/family-drive/allowed_emails` and confirm that account is refused within about 2 hours (or at once after deleting its Cognito user).

**Import from Google Drive** (needs [setup step 10](guides/setup-from-scratch.md#step-10-optional-google-drive-import); use a test folder in Family Drive):

- [ ] From **+ New**, import a few ordinary files (a photo, a PDF): Google asks for consent the first time, the Picker opens on **My Drive**, and the files appear in the open folder after **Done**.
- [ ] From the ⋮ menu, import a nested folder (a folder with a subfolder and an empty folder): the structure is recreated, the empty folder included.
- [ ] Import a Google Doc and a Google Sheet: they arrive as `.pdf` and `.xlsx` and open. A Google Form is listed as not supported.
- [ ] Run the same imports again: everything is "Already imported" and nothing new appears. Put a different file with the same name as an imported one in Google Drive and import it: it lands as `name (1).ext`.
- [ ] Start an import of something large and press **Cancel**: the rest are marked cancelled. While one runs, reloading the page asks first.
- [ ] On a phone (best-effort, not a blocker): import one photo.

## Known gaps

- Without a custom domain (see **Use a custom domain** above), the CloudFront link changes if the app stack is recreated. Home-screen installs point at the old link, so everyone has to re-add the app after that.
- Home-screen app on iPhone: iOS runs it separately from Safari, so you sign in once more inside it. If Google sign-in opens in Safari and doesn't come back, use the drive from Safari instead.
- Import from Google Drive runs in the browser tab: closing it stops the import (re-running picks up where it left off, skipping what's done). Files over 500 MB, and Google Docs/Sheets/Slides whose converted copy would be over about 10 MB, have to be downloaded from Google by hand. The Google token lasts about an hour, so a very long import can fail part-way; run it again.

- The IAM policies are based on the Terraform resources in this repo and haven't been exercised against every AWS provider read. If a run reports `AccessDenied` for a `Get…` or `List…` action, add that action to the matching policy file.
