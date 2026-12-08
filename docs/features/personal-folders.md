# Personal folders

Each family member can have a private folder, `Personal/<email>/`, next to the shared drive.
This is the technical reference for someone changing this code or infrastructure. It builds on
[auth-and-access.md](auth-and-access.md) (claims, principal tags, the whole IAM policy) and
[global-drive.md](global-drive.md) (how each Storage Browser operation calls S3); this doc covers
only what is specific to personal folders.

Keep this file in step with the code: change it in the same PR as any change to personal folders.

## 1. Purpose and user-facing behaviour

- A person whose access level has `"personal": true` sees their own folder on **Home**, next to
  `Global/` (and `Deleted/` if they manage it). Its prefix is `Personal/<their email>/`.
- In their folder they can do everything the shared drive offers a writer, whatever their
  `global` level: upload, create folders, download, preview, Copy, Move, Edit, Delete (to
  `Deleted/`) and Import from Google Drive (the import calls it "My files"). With the `archive`
  flag too, they also Archive, Retrieve and Unarchive.
- Nobody else can open the folder from the app, and Home never lists other people's folders. Two
  things leave it, though: Delete puts a file in `Deleted/Personal/<email>/`, which trash managers
  see, and Archive puts it in `Archived/Personal/<email>/`, which **everyone with `archive` can list
  and read**, with the owner's email in the path. Archive's confirmation says so. Only the owner
  can unarchive it back ([ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md)).
- Copy and Move stay inside the folder: there is no moving files between a personal folder and
  the shared drive.
- The AWS account owner can still see every folder in the S3 console; the privacy is an app
  boundary, not encryption.
- Without `personal`, the folder isn't listed and IAM refuses it. Files already there stay in S3.

## 2. S3 layout

Bucket `family-drive-files-<account>` (retained foundation stack, `infra/foundation/files.tf`).

- **Keys:** `Personal/<email>/<folders>/<name>`, where `<email>` is the person's email in lower
  case, e.g. `Personal/linh.hua@gmail.com/Tax 2026/receipt.pdf`. Folders and placeholders work
  as in `Global/`.
- **Nothing is created up front.** The folder appears in S3 with its first file; until then Home
  still lists it and it opens empty.
- **Metadata:** none of the app's own, as in `Global/`.
- **Versioning:** on; noncurrent versions expire after 30 days (`expire-noncurrent-versions`).
- **Lifecycle:** `intelligent-tiering-personal` moves current versions to `INTELLIGENT_TIERING` at
  day 0 with no archive tiers ([ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md));
  `abort-incomplete-multipart-uploads` after 7 days.
- **Delete** moves files to `Deleted/Personal/<email>/<path>/<name> (deleted <time> <tag>)<ext>`.
  That part of `Deleted/` follows the Deleted folder's rules (30-day auto-empty,
  [ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md), [ADR 0012](../adr/0012-deleted-folder-auto-empties-after-30-days.md)).

### Why the key is the email

The folder name is the `email` principal tag rather than the Identity Pool identity ID (Amplify's
usual `{entity_id}` paths). The Identity Pool is the shared one in `aws-shared-infra`'s root
stack, which Family Drive finds by name (`infra/shared_signin.tf`). Identity IDs change whenever
that stack is recreated, so ID-keyed folders would be orphaned. The email
survives that, matches the allowlist and is readable in the console
([ADR 0009](../adr/0009-personal-folders-keyed-by-email.md)).

## 3. Access control

### The tags involved

| Tag | From | Role here |
|---|---|---|
| `email` | ID-token `email` claim (Google's, via the IdP attribute mapping) | names the only folder the caller may touch |
| `personal` | ID-token claim added by pre token generation from `"personal": true` in SSM `/shared-infra/apps/family-drive/access` | turns the folder on (`yes`) or off (`no`/missing) |

Both are mapped by the shared identity pool's `aws_cognito_identity_pool_provider_principal_tag.shared`
(`aws-shared-infra/identity_pool.tf`), with `use_defaults = false`. The trust policy allows `sts:TagSession`, without
which the tags would be refused.

### IAM statements

From `aws_iam_role_policy.authenticated` (`infra/identity.tf`). In Terraform the policy variable is
written `$${aws:PrincipalTag/email}` so Terraform leaves it for IAM to resolve per request.

| Sid | Actions | Resource | Conditions | Needed for |
|---|---|---|---|---|
| `ListOwnPersonalFolder` | `s3:ListBucket`, `s3:ListBucketVersions` | the bucket | `s3:prefix` like `Personal/${aws:PrincipalTag/email}/` or `…/*`; `aws:PrincipalTag/personal` = `yes` | list, search, pager count, Copy/Move destination picker, Delete of a folder, listing a file's earlier versions |
| `ManageOwnPersonalObjects` | `s3:GetObject`, `s3:GetObjectVersion`, `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload`, `s3:ListMultipartUploadParts` | `Personal/${aws:PrincipalTag/email}/*` | `personal` = `yes` | everything on files: download, preview, upload (incl. multipart), create folder, Copy, Move, Edit, the original's removal on Delete, Google import, restoring an earlier version |
| `MoveOwnPersonalFilesToDeleted` | `s3:PutObject` | `Deleted/Personal/${aws:PrincipalTag/email}/*` | `personal` = `yes` | Delete's copy into `Deleted/` |

The version actions ([ADR 0020](../adr/0020-writers-restore-earlier-versions.md)) let the owner
list a file's earlier versions and restore one by copying it on top; nothing grants
`s3:DeleteObjectVersion` here, so history can't be erased from the app.

There is no statement for `Personal/*` in general, so a request for another person's folder, or
for `Personal/` itself, matches nothing and S3 returns `AccessDenied`, whatever the browser sends.

People with `trash` = `yes` can list, read and purge `Deleted/Personal/<anyone>/` through the
`Deleted/` statements, so trash managers see files deleted from everyone's folders (accepted by
the owner in ADR 0011). They can't restore into someone else's folder: they have no write there.

People with `archive` = `yes` can list and read all of `Archived/`, including
`Archived/Personal/<anyone>/`, and writers among them can retrieve any of it
([archived-folder.md](archived-folder.md#iam-statements)). Only `ManageOwnArchivedObjects`
(`Archived/Personal/${aws:PrincipalTag/email}/*`) and `ManageOwnPersonalObjects` let a file go back,
so only the owner can unarchive it.

### What the UI hides versus what IAM enforces

| UI | Source | Enforced by |
|---|---|---|
| Home lists `Personal/<own email>/` only when `personal` is `yes` and the email is known | `listDriveLocations()` in `web/src/locationPolicy.ts` | `ListOwnPersonalFolder`, `ManageOwnPersonalObjects` need `personal` = `yes` |
| Home never lists anyone else's folder | `listDriveLocations()` (replaces the Amplify adapter's `listLocations`; listing everyone's would mean shipping the allowlist to the browser) | no statement matches another email |
| The personal location always has `["delete", "get", "list", "write"]`, and `restoreVersions` | `locationPolicy()` (kind `personal`) | same statements, independent of `global_access` |
| **+ New** shown (disabled outside a writable location) when the person can write somewhere; **My files** in the sidebar only with the folder | `showNew` in `web/src/driveHost/DriveView.tsx`, `driveLocations()` | |
| Restore refuses targets in another person's folder with a clear message | `canWriteAt()` in `web/src/locationPolicy.ts`, `cantWriteMessage()` in `trash.ts` | no write on that folder |

### Lower-casing the email

`personalPrefix()` trims and lower-cases the email. IAM compares the prefix with the raw `email`
tag case-sensitively, so the two agree only because Google sends emails in lower case. An email
claim with capitals would get `AccessDenied` in that person's own folder.

### No Copy or Move between the shared drive and a personal folder

Storage Browser's Copy (and Move, which reuses Copy's destination picker) only offers folders
inside the location that is open, and each location is one prefix. So the limit comes from the
UI, not from IAM: a person with `personal` could copy `Global/` → own folder with their
credentials (read on `Global/*`, write on their folder), and a writer the other way. Adding
cross-location moves would mean a destination picker that spans locations; it isn't built.

## 4. Flows

### Home and opening the folder

```mermaid
sequenceDiagram
    participant App as App.tsx
    participant D as Drive.tsx
    participant SB as Storage Browser
    participant S3

    App->>App: currentUser(): email + access from the ID token
    App->>D: email, access
    D->>SB: config.listLocations = listDriveLocations(bucket, email, access)
    SB->>D: Home: listLocations()
    D-->>SB: Global/, Personal/a@x.com/ (if personal), Deleted/ (if trash)
    SB->>S3: ListObjectsV2 Prefix=Personal/a@x.com/ Delimiter=/
    Note over S3: IAM: s3:prefix matches Personal/${aws:PrincipalTag/email}/ and personal = yes
    S3-->>SB: rows (empty until the first upload)
```

### A request for someone else's folder

```mermaid
sequenceDiagram
    participant B as A's browser (A's credentials)
    participant S3

    B->>S3: ListObjectsV2 Prefix=Personal/b@x.com/
    Note over S3: email tag is a@x.com, no statement matches
    S3-->>B: 403 AccessDenied
    B->>S3: GetObject Personal/b@x.com/secret.pdf
    S3-->>B: 403 AccessDenied
```

### Delete in a personal folder

```mermaid
sequenceDiagram
    participant DV as DeleteView
    participant S3

    DV->>S3: CopyObject Personal/a@x.com/x.pdf to Deleted/Personal/a@x.com/x (deleted time tag).pdf
    Note over S3: MoveOwnPersonalFilesToDeleted
    DV->>S3: DeleteObject Personal/a@x.com/x.pdf (only after the copy)
    Note over S3: ManageOwnPersonalObjects, leaves a noncurrent version for 30 days
```

Upload, download, Copy, Move, Edit and import call S3 exactly as in `Global/`
([global-drive.md](global-drive.md#4-flows)), with the personal prefix.

## 5. Code map

| Area | Files | Tests |
|---|---|---|
| Prefix, location, Home list | `web/src/locationPolicy.ts` (`PERSONAL_PREFIX`, `personalPrefix`, `locationKind`, `locationPolicy`, `listDriveLocations`) | `web/test/locationPolicy.test.ts` |
| `personal` claim in the SPA | `web/src/access.ts` | `web/test/access.test.ts` |
| Email from the ID token | `web/src/session.ts` (`currentUser`, `emailFromIdTokenPayload`) | `web/test/session.test.ts` |
| Drive wiring, sidebar, **+ New**, import label | `web/src/pages/Drive.tsx`, `web/src/driveHost/DriveView.tsx`, `importFolderLabel` in `web/src/googleImport/GoogleImportView.tsx` | playground |
| Restore's write check | `web/src/locationPolicy.ts` (`canWriteAt`), `web/src/trash/trash.ts` (`cantWriteMessage`) | `web/test/trash.test.ts` |
| `personal` flag → claim | `aws-shared-infra/functions/cognito-triggers/src/apps/familyDrive.ts`, `preTokenGeneration.ts` | `familyDrive.test.ts`, `handlers.test.ts` (in `aws-shared-infra`) |
| IAM statements | `infra/identity.tf` | `terraform validate` |
| `access` validation | `parseAccess()` in `aws-shared-infra/functions/cognito-triggers/src/apps/familyDrive.ts`, at sign-in only | `familyDrive.test.ts` |
| Lifecycle | `infra/foundation/files.tf` | |
| Playground | `web/src/playground/main.tsx`, `mockDrive.ts` (signed in as `you@example.com`) | |

## 6. Configuration

| Kind | Name | Used for |
|---|---|---|
| SSM | `/shared-infra/apps/family-drive/access`, key `"personal": true` per email | turns the folder on; default `false` |
| SSM | `/shared-infra/apps/family-drive/allowed_emails` | the person must be allowlisted at all |
| `config.json` | `filesBucket`, `region` | bucket for the location |

No Terraform variables or Google Cloud settings are specific to personal folders. A change to
`access` takes effect at the person's next token refresh or sign-in, with no pipeline run
([auth-and-access.md](auth-and-access.md#6-configuration)).

## AWS

### Services and resources (all `ap-southeast-1`)

| Resource | Name | Terraform address | Stack |
|---|---|---|---|
| Files bucket and lifecycle rule `intelligent-tiering-personal` | `family-drive-files-<account>` | `aws_s3_bucket.files`, `aws_s3_bucket_lifecycle_configuration.files` | `infra/foundation/` (retained) |
| Principal tag mapping (`email`, `personal`) | Identity pool `shared-infra` | `aws_cognito_identity_pool_provider_principal_tag.shared` | `aws-shared-infra` |
| Authenticated role policy | `family-drive-authenticated` / `drive-access` | `aws_iam_role_policy.authenticated` | `infra/` |
| Pre token generation Lambda (adds `personal`) | `shared-infra-pre-token-generation` | `aws_lambda_function.trigger["pre-token-generation"]` | `aws-shared-infra` |
| Access levels | `/shared-infra/apps/family-drive/access` | set by hand | `aws-shared-infra/foundation/` |

### API calls

The same S3 operations as the shared drive (`ListObjectsV2`, `PutObject`, multipart, `HeadObject`,
presigned `GetObject`, `CopyObject`, `DeleteObject`), with keys under `Personal/<email>/`. The
tags are set once per credential exchange (`GetCredentialsForIdentity` →
`AssumeRoleWithWebIdentity` + `TagSession`), not per request.

### IAM for the pipeline

`ci/iam/app-pipeline-identity-policy.json`: `SharedSignInRead`, `SharedUserPoolRead` and
`SharedIdentityPoolRead` (read-only lookups of the shared sign-in) and the `AppRoles*` statements
(the role and its policy). The pipeline doesn't touch the tag mapping: it is `principal_tags` in
`aws-shared-infra` ([ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md)).

### Service configuration as deployed

- Tag mapping `email` = `email`, `personal` = `personal` (with `global_access`, `trash`, `archive`), for the
  user pool provider `cognito-idp.ap-southeast-1.amazonaws.com/<pool id>`, `use_defaults = false`.
- Trust policy allows `sts:AssumeRoleWithWebIdentity` and `sts:TagSession`.
- `ListBucket` statements use `StringLike` on `s3:prefix`; object statements use the policy
  variable in the resource ARN.

### Limits and quotas

- **Session tag values:** up to 256 characters, letters, digits, spaces and `_.:/=+-@` only.
  Ordinary emails fit; one with other characters (e.g. `+` is fine, `'` isn't) would fail the
  credential exchange for that person.
- **Case:** `s3:prefix` and resource ARNs compare case-sensitively; see "Lower-casing the email".
- **Everything else** (5 GB copy, multipart, 15-minute presigned URLs, 1-hour credentials) is as in
  [global-drive.md](global-drive.md#limits-and-quotas).

### Observability

- `AccessDenied` in your own folder: the tag mapping is missing (`personal` or `email` not in
  `principal_tags` in `aws-shared-infra`), the
  `personal` claim isn't `yes` yet (no token refresh since the change), or the email claim has
  capitals.
- `AccessDenied` on someone else's folder: expected.
- To see the tags a session got, enable CloudTrail and look at `AssumeRoleWithWebIdentity` events
  for `family-drive-authenticated` (`principalTags` in the request).
- S3 storage metrics per prefix aren't available by default; use the CLI below or S3 Storage Lens.

### Cost

The same as the shared drive per GB and per request (Intelligent-Tiering, request and transfer
prices in [global-drive.md](global-drive.md#cost)). There is no per-folder charge, and empty
folders cost nothing because nothing exists in S3 until the first upload.

### Inspect and operate

Who has a folder in S3, and how big each is:

```bash
aws s3api list-objects-v2 --bucket family-drive-files-<account> --prefix "Personal/" --delimiter / --query "CommonPrefixes[].Prefix"
```

```bash
aws s3 ls --summarize --human-readable --recursive "s3://family-drive-files-<account>/Personal/<email>/"
```

Check the tag mapping:

```bash
aws cognito-identity get-principal-tag-attribute-map --identity-pool-id <identity pool id> --identity-provider-name cognito-idp.ap-southeast-1.amazonaws.com/<pool id>
```

The commands assume `AWS_REGION=ap-southeast-1`.

**Prove isolation with one person's credentials.** Signed in as A, copy A's ID token from the
browser's localStorage (key `CognitoIdentityServiceProvider.<client id>.<username>.idToken`), then
run these (the two Cognito Identity calls need no AWS credentials of your own; add
`--no-sign-request` if none are configured):

```bash
LOGINS="cognito-idp.ap-southeast-1.amazonaws.com/<pool id>=<A's ID token>"
```

```bash
ID=$(aws cognito-identity get-id --identity-pool-id <identity pool id> --logins "$LOGINS" --query IdentityId --output text)
```

```bash
aws cognito-identity get-credentials-for-identity --identity-id "$ID" --logins "$LOGINS"
```

Put the returned `AccessKeyId`, `SecretKey` and `SessionToken` into `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` in a fresh shell, then:

```bash
aws s3api list-objects-v2 --bucket family-drive-files-<account> --prefix "Personal/<A's email>/" --max-items 5
```

```bash
aws s3api list-objects-v2 --bucket family-drive-files-<account> --prefix "Personal/<B's email>/" --max-items 5
```

The first succeeds (if A has `personal`); the second fails with `AccessDenied`. Close that shell
afterwards: the credentials are valid for an hour. Without signing in, the IAM policy simulator
does the same check:

```bash
aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::<account>:role/family-drive-authenticated --action-names s3:GetObject --resource-arns "arn:aws:s3:::family-drive-files-<account>/Personal/b@x.com/file.txt" --context-entries ContextKeyName=aws:PrincipalTag/email,ContextKeyValues=a@x.com,ContextKeyType=string ContextKeyName=aws:PrincipalTag/personal,ContextKeyValues=yes,ContextKeyType=string
```

It should report `implicitDeny`; with `ContextKeyValues=b@x.com` for `email`, `allowed`.

**Give someone files privately:** upload them to `Personal/<their email>/` in the S3 console.

**Remove a departed person's folder** (after they're off the allowlist):

```bash
aws s3 rm --recursive "s3://family-drive-files-<account>/Personal/<email>/"
```

Versioning keeps the removed files as noncurrent versions for 30 days.

## 7. Limits and failure modes

| Situation | What happens |
|---|---|
| Person removed from the allowlist | Their folder stays in S3, unreachable from the app. Re-adding the same email brings it back as it was. Their files in `Deleted/Personal/<email>/` are auto-emptied after 30 days. |
| `personal` turned off | Folder hidden on Home and refused by IAM after their next token refresh; files stay. Turning it back on restores access. |
| App stack destroyed and rebuilt | Sign-in isn't touched; every folder is still there. |
| `aws-shared-infra`'s root stack rebuilt | New identity pool and user pool, same emails, so every folder is still there. |
| Email changes (new Google account) | It's a different folder; move the files in the console. |
| Email claim with capitals | `AccessDenied` in their own folder. |
| Tag missing from `principal_tags` in `aws-shared-infra` | No `email`/`personal` tag: folder refused. Add it there and apply that stack. |
| Trash manager restores a file from another person's folder | Refused before trying: "It was in `<email>`'s personal folder, which only they can write to." |
| Copy or Move to the shared drive | Not offered; download and upload instead (a writer only). |

Failure messages for upload, Move, Delete and Edit are the shared drive's
([global-drive.md](global-drive.md#7-limits-and-failure-modes)).

## 8. Testing

- **Unit tests:** `npm test --prefix web` (`driveLocation`: lower-cased prefix, full-access
  location, Home lists only the signed-in person's folder and none when the email is unknown;
  `access`; `locationPolicy`: `canWriteAt` allows only the person's own folder) and
  `npm --prefix functions/cognito-triggers test` in `aws-shared-infra` (the `personal` flag and claim).
- **Playground:** `/playground.html?view=drive` (signed in as `you@example.com`, with a personal
  folder); `&access=read` hides it, `&access=read%2Bpersonal` shows a read-only `Global/` with a
  writable personal folder.
- **Manual:** the Home, personal folder, cross-folder denial and access-level items in
  [deployment.md's end-to-end checklist](../deployment.md#end-to-end-test-checklist), plus the
  credential check above.

## 9. Decisions and history

- [ADR 0009](../adr/0009-personal-folders-keyed-by-email.md): personal folders keyed by email, enforced with principal tags.
- [ADR 0010](../adr/0010-per-person-access-levels-in-ssm.md): the `personal` flag.
- [ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md): Delete into `Deleted/Personal/<email>/`, trash managers see it.
- [ADR 0023](../adr/0023-sign-in-moves-to-aws-shared-infra.md): the identity pool and tag mapping move to `aws-shared-infra`.
- [ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md): Archive into `Archived/Personal/<email>/`, everyone with `archive` sees it, only the owner unarchives.
- [ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md), [ADR 0004](../adr/0004-retained-foundation-and-disposable-app-stack.md): no backend; disposable app stack (why not identity IDs).
- Tickets: #14 (personal folders), #15 (access levels), #24 (Deleted folder), #28 (this doc).
