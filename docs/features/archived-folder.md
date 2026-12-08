# Archived folder (Deep Archive)

Files a person knows they won't open for a long time can be **archived**: they move to
`Archived/<original path>` in S3 Glacier Deep Archive, the cheapest S3 storage class. An archived
file can't be read until it is **retrieved** (about 48 hours, then readable for 7 days), and can
then be **unarchived** back to where it was. This is the technical reference for someone changing
this code or infrastructure. The decision is
[ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md), which partly supersedes
[ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md); who can do what is
[ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md). The work was tracked in #125
(slices #126–#133); one shared folder behind the `archive` flag is #208.

Keep this file in step with the code: change it in the same PR as any change to the Archived folder.

## 1. Purpose and user-facing behaviour

**Archived is one folder.** Everyone with the `archive` flag sees it on Home and in the sidebar,
between **My files** and **Deleted**, and sees all of it: files archived from the shared drive
(`Global/…`) and from every person's personal folder (`Personal/<email>/…`). Its top level is
listed from S3 like any folder. People without `archive` don't see it and can't archive.

**With `archive`:**
- **Archive** in the ⋮ menu (and the selection toolbar) of the shared drive (with `global_access` =
  `write`) and their own folder (with `personal` = `yes`), for files and folders. It always asks
  first: "Archive N items? Archived files take up to 48 hours to retrieve, and are billed for at
  least 180 days." When a selected item is in their personal folder it adds: "Everyone who can open
  Archived will see files archived from your folder." It ends with "N items archived." or the
  reasons some weren't.
- **Retrieve** anywhere in `Archived/`, for anyone who writes the shared drive or has a personal
  folder, including files archived from someone else's folder.
- **Unarchive** where they could write the original place: files from `Global/` with `global_access`
  = `write`, and files from their own folder. Nobody unarchives into someone else's folder.

**In `Archived/`**, for everyone who can open it:
- A note above the list: "Files here are in deep storage. Retrieving one takes up to 48 hours;
  it then stays downloadable for 7 days."
- Each file shows its state next to its name: **Archived**, **Retrieving…** or **Available until
  \<date\>**. The state is read from S3 whenever the list is (re)loaded: **refresh** to check.
- A file that isn't available can't be opened (its name is greyed out) and **Download** is
  disabled for it. Download is also disabled for folders, which may hold files that aren't
  available. Once available, Download and preview work as anywhere else.
- Upload, Create folder, Copy, Move, Edit and Delete never show. To delete an archived file,
  unarchive it first, then Delete as usual.
- **Retrieve** asks S3 for a Bulk retrieval kept for 7 days, for the selected files or every file
  under a selected folder. It always asks first, since retrieval costs money: "Retrieve N items?
  They'll be ready to download in up to 48 hours and stay available for 7 days." Files already
  being retrieved or already available are skipped with a note, not an error.
- **Unarchive** puts each selected retrieved file (or every file under a selected folder) back
  where it was, never over a file that's there now. If a selected copy may be younger than 180
  days, the confirmation says an early-deletion charge applies.

## 2. S3 layout and lifecycle

Bucket `family-drive-files-<account>` (retained foundation stack, `infra/foundation/files.tf`).

### Keys

`archivedKey()` in `web/src/archive/archive.ts` keeps the whole original key under `Archived/`;
`unarchivedKey()` strips it again:

```
Global/photos/a.jpg            → Archived/Global/photos/a.jpg
Personal/b@x.com/tax 2019.pdf  → Archived/Personal/b@x.com/tax 2019.pdf
```

- **No name stamp** (unlike `Deleted/`): archivers can list and read their part of `Archived/`,
  so Archive checks the target with `HeadObject` first and refuses a clash ("A file with this name
  is already archived at …"). It never overwrites.
- **Folders:** placeholders (`…/name/`) aren't archived; they're removed once every file under
  them has moved, so empty folders disappear on Archive.
- **The top level** (`Archived/` itself) is listed from S3 like any folder: `archive` holders may
  list all of `Archived/`, every person's email in `Personal/<email>/` included (ADR 0024).
- **No migration:** the layout is the same as before #208, so files archived earlier are already
  where the single folder expects them.

### Storage class and retrieval

- Archive copies with `CopyObject` and `StorageClass: DEEP_ARCHIVE`.
- Retrieve calls `RestoreObject` with `Days: 7` and `GlacierJobParameters.Tier: Bulk`.
  `RestoreAlreadyInProgress` is treated as success.
- The status lives on the object, not in a database: `ListObjectsV2` with
  `OptionalObjectAttributes: ["RestoreStatus"]` for the list, `HeadObject`'s `x-amz-restore` for
  one key (`archiveStatus()`).
- Unarchive copies back without a storage class, so the file lands in `STANDARD` and the
  Intelligent-Tiering rule for `Global/` or `Personal/` picks it up.

### Lifecycle

| Rule (`infra/foundation/files.tf`) | Applies to | Effect |
|---|---|---|
| `deep-archive-archived-folder` | `Archived/` | Current versions transition to `DEEP_ARCHIVE` at 0 days: a backstop for anything that lands there in another class |
| `intelligent-tiering-global` / `-personal` | `Global/`, `Personal/` only | Never match `Archived/` |
| `expire-noncurrent-versions` | whole bucket | Noncurrent versions expire after 30 days, including the one Archive leaves at the original key and the one Unarchive leaves under `Archived/`; a delete marker left with no versions behind it is removed (`expired_object_delete_marker`) |
| `abort-incomplete-multipart-uploads` | whole bucket | 7 days |

### What each action leaves behind

| After | At the original key | Under `Archived/` |
|---|---|---|
| **Archive** | a delete marker; the file's last version is noncurrent for 30 days (in its old class) | the archived copy, current, in Deep Archive |
| **Retrieve** | unchanged | the same object, plus a temporary readable copy (Standard rates) for 7 days |
| **Unarchive** | a new current version (Standard, then Intelligent-Tiering) | a delete marker; the archived version is noncurrent for 30 days (still in Deep Archive), then expires, and the marker with it |

## 3. Access control

### Session tags

The `archive` flag (`"archive": true` in SSM `/shared-infra/apps/family-drive/access`, claim and
session tag `archive` = `yes`; [ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md))
decides who sees the Archived folder. With it, `global_access` and `personal` decide who archives,
retrieves and unarchives, as they decide who writes the original place
([auth-and-access.md](auth-and-access.md#id-token-claims-and-principal-tags)). The flag is parsed
by the Family Drive mapper in `aws-shared-infra` and must be in its identity pool's
`principal_tags`; without the tag nobody sees Archived.

### IAM statements

From `aws_iam_role_policy.authenticated` in `infra/identity.tf`:

| Sid | Actions | Resource | Condition | Needed for |
|---|---|---|---|---|
| `ListArchivedFolder` | `s3:ListBucket` | the bucket | `s3:prefix` like `Archived/`, `Archived/*`; `archive` = `yes` | listing all of Archived, statuses, folders for Retrieve/Unarchive |
| `ReadArchivedObjects` | `s3:GetObject` | `Archived/*` | `archive` = `yes` | `HeadObject` (status, clash check), download once retrieved, Unarchive's copy source |
| `RetrieveArchivedObjectsAsSharedWriter` | `s3:RestoreObject` | `Archived/*` | `archive` = `yes`, `global_access` = `write` | Retrieve |
| `RetrieveArchivedObjectsAsPersonalOwner` | `s3:RestoreObject` | `Archived/*` | `archive` = `yes`, `personal` = `yes` | Retrieve |
| `ManageArchivedSharedObjects` | `s3:PutObject`, `s3:DeleteObject` | `Archived/Global/*` | `archive` = `yes`, `global_access` = `write` | Archive's copy in, Unarchive's removal |
| `ManageOwnArchivedObjects` | `s3:PutObject`, `s3:DeleteObject` | `Archived/Personal/${aws:PrincipalTag/email}/*` | `archive` = `yes`, `personal` = `yes` | the same in your own part |
| `WriteDriveObjects`, `ManageOwnPersonalObjects` | `s3:PutObject`, `s3:DeleteObject`, … | `Global/*`, your own `Personal/…/*` | as before | Archive's removal of the original; Unarchive's copy back |

The permissions boundary `family-drive-boundary` (`infra/foundation/boundary.tf`) allows
`Archived/*` and `s3:RestoreObject`; it must be applied (foundation pipeline) before the app stack.

### What the UI hides versus what IAM enforces

| UI | Source | Enforced by |
|---|---|---|
| Home and the sidebar list Archived only with `archive`; S3 lists everything in it | `listDriveLocations()` (`web/src/locationPolicy.ts`) | `ListArchivedFolder`, `ReadArchivedObjects` |
| Archive shown where the open folder has `archive` (where `move` is, with the flag) | `shownWhere("archive")`, checked by the ⋮ menu (`withPolicy`) | `ManageArchived*` `PutObject`, plus the write statements |
| Archive warns when a selected item is in a personal folder | `fromPersonalFolder()` in `web/src/archive/ArchiveViews.tsx` | nothing: it's a notice |
| Retrieve shown where the open folder has `retrieve` (anywhere in `Archived/`, for writers) | `shownWhere("retrieve")`; `locationPolicy()` | `RetrieveArchivedObjects*` |
| Unarchive shown where the open folder has `unarchive` (some original place under it is writable) | `shownWhere("unarchive")`; `locationPolicy()` | `ManageArchived*`, plus the write statements |
| No Upload, Create folder, Copy, Move, Edit or Delete in `Archived/` | `locationPolicy()` (kind `archived`: permissions `["get", "list"]`, no `write` or `move`) | `PutObject` is allowed (Archive needs it), so this is display only |
| Opening and Download blocked until a file is available | `fileStatus` and the `download` override in `web/src/archive/feature.ts` | S3 itself: `InvalidObjectState` |
| Unarchive refuses targets the person can't write, with a reason | `canWriteAt()`, `cantWriteMessage()` | the write statements |

Storage Browser's own `hide` only sees a location's permission strings, which can't tell an
archiver's `Archived/Global/` from read-only `Global/` (both `get` + `list`). So our actions name the
capability they need (`shownWhere`), and the drive's ⋮ menu checks it against the open folder's
policy (#127).

With raw credentials an `archive` holder who writes can still `DeleteObject` under the part of
`Archived/` they can write (Unarchive needs it). That only adds a delete marker: versioning keeps
the archived version for 30 days, so an admin can recover it meanwhile. Nobody holds
`s3:DeleteObjectVersion` on `Archived/`; only trash managers hold it, on `Deleted/`.

## 4. Flows

All S3 calls go through the drive storage (`web/src/storage/`), whose S3 adapter uses
`@aws-sdk/client-s3`.

### Archive

```mermaid
sequenceDiagram
    participant AV as ArchiveView (DeleteView parts)
    participant A as archive()
    participant S3

    AV->>AV: confirm "Archive N items? … 48 hours … 180 days."
    opt folder (key ends in /)
        A->>S3: ListObjectsV2 Prefix=folder/ (every page)
    end
    loop each file
        A->>S3: HeadObject Archived/<key>
        alt exists
            A-->>AV: A file with this name is already archived at …
        else 404
            A->>S3: CopyObject to Archived/<key>, StorageClass DEEP_ARCHIVE
            A->>S3: DeleteObject original (adds a delete marker)
        end
    end
    opt folder and every file moved
        A->>S3: DeleteObject each folder placeholder (errors ignored)
    end
    A-->>AV: N items archived, M not archived, with reasons
```

### Listing and status

```mermaid
sequenceDiagram
    participant SB as Storage Browser list
    participant W as withArchiveStatus()
    participant S3

    SB->>W: listLocationItems(prefix in Archived/)
    par
        W->>S3: Storage Browser's own ListObjectsV2
    and
        W->>S3: ListObjectsV2 with OptionalObjectAttributes RestoreStatus
    end
    W->>W: record storage class and retrieval per key
    W-->>SB: the rows; FileTable shows each file's status
```

### Retrieve

```mermaid
sequenceDiagram
    participant RV as RetrieveView
    participant R as retrieve()
    participant S3

    RV->>RV: confirm "Retrieve N items? … 48 hours … 7 days."
    loop each file (folder: ListObjectsV2 first)
        R->>S3: HeadObject (storage class, x-amz-restore)
        alt not in deep storage
            R-->>RV: FAILED: nothing to retrieve
        else being retrieved or available
            R-->>RV: COMPLETE with a note (skipped)
        else archived
            R->>S3: RestoreObject Days=7 Tier=Bulk
        end
    end
    Note over S3: about 48 hours later: x-amz-restore ongoing-request="false", expiry-date=…
```

"In deep storage" means storage class `DEEP_ARCHIVE` or `GLACIER`: Retrieve accepts both, though
Archive only ever writes `DEEP_ARCHIVE`. Folders have nothing to retrieve; their placeholders are
left alone.

### Unarchive

```mermaid
sequenceDiagram
    participant UV as UnarchiveView
    participant U as unarchive()
    participant S3

    UV->>UV: confirm (early-deletion charge if a copy may be < 180 days old)
    loop each file (folder: ListObjectsV2 first)
        U->>U: canWriteAt(original), else refuse with the reason
        U->>S3: HeadObject archived key
        alt not available
            U-->>UV: Retrieve it first (up to 48 hours).
        else
            U->>S3: HeadObject original
            alt exists
                U-->>UV: A file with this name is already at …
            else 404
                U->>S3: CopyObject archived key to original (STANDARD)
                U->>S3: DeleteObject archived key (adds a delete marker)
            end
        end
    end
    opt folder and every file unarchived
        U->>S3: DeleteObject each folder placeholder (errors ignored)
    end
    U-->>UV: N items unarchived, M not, with reasons
```

- "Not available" applies only to `DEEP_ARCHIVE` and `GLACIER` objects that aren't retrieved. An
  object under `Archived/` in any other class (one the backstop rule hasn't moved yet) is
  unarchived without the "retrieve first" check.
- As with Archive, folder placeholders under a selected folder are removed once every file under
  it is back, so the empty folder disappears from `Archived/`.

## 5. Code map

| Area | Files | Tests |
|---|---|---|
| The `archive` flag | `web/src/access.ts`; the mapper in `aws-shared-infra/functions/cognito-triggers/src/apps/familyDrive.ts` | `web/test/access.test.ts` |
| Location kind `archived`, capabilities `archive`, `retrieve` and `unarchive`, Home order | `web/src/locationPolicy.ts` (`ARCHIVED_PREFIX`, `locationPolicy`, `shownWhere`, `hiddenHere`) | `web/test/locationPolicy.test.ts` |
| The ⋮ menu's policy check | `web/src/fileList/actionsStore.ts` (`withPolicy`), `ActionsMenu.tsx`; `composeFeatures().needs` in `web/src/driveHost/feature.ts` | `fileList.test.tsx`, `driveHost.test.tsx` |
| Rules: archive, retrieve, unarchive (over the drive storage, `ArchiveOps`) | `web/src/archive/archive.ts`; reuses `eachFile`, `cantWriteMessage` from `web/src/trash/trash.ts` | `web/test/archive.test.ts` |
| Actions and views (reuse the Deleted folder's batch view), the personal-folder warning | `web/src/archive/actions.ts`, `ArchiveViews.tsx`; `makeBatchView` in `web/src/trash/TrashViews.tsx` | `archive.test.ts` (wording) |
| Status per file, Download override, note | `web/src/archive/status.ts`, `web/src/archive/feature.ts` | `web/test/archiveStatus.test.ts` |
| Status in the list, blocked names | `fileStatus` in `web/src/driveHost/feature.ts` and `DriveView.tsx`; `web/src/fileList/FileTable.tsx`; `.file-status` in `web/src/styles.css` | `fileList.test.tsx` |
| S3 operations (copy with a storage class, retrieve, status) | `web/src/storage/s3Storage.ts`, `memoryStorage.ts` | `driveStorage.test.ts` (contract), `s3Storage.test.ts` |
| IAM, boundary, lifecycle | `infra/identity.tf`, `infra/foundation/boundary.tf`, `infra/foundation/files.tf` | `terraform validate`, the table test |
| Playground | `web/src/playground/mockDrive.ts` (files in all three states, one from another person's folder; a retrieval finishes after about 5 s; `+archive` in `&access=`) | |

## 6. Configuration

The `archive` flag in SSM `/shared-infra/apps/family-drive/access` (set in `aws-shared-infra`). No
`config.json` key. The retrieval tier (`Bulk`) and days
(7) are `RETRIEVAL` in `web/src/archive/archive.ts`.

## AWS

### Services and resources (all `ap-southeast-1`)

| Resource | Name | Terraform address | Stack |
|---|---|---|---|
| Lifecycle rule `deep-archive-archived-folder` | `family-drive-files-<account>` | `aws_s3_bucket_lifecycle_configuration.files` | `infra/foundation/` (retained) |
| Permissions boundary (`Archived/*`, `s3:RestoreObject`) | `family-drive-boundary` | `aws_iam_policy.boundary` | `infra/foundation/` |
| Role policy (the `*Archived*` statements) | role `family-drive-authenticated` | `aws_iam_role_policy.authenticated` | `infra/` |

### API calls

| Operation | S3 API (via `@aws-sdk/client-s3`) |
|---|---|
| Archive a file | `HeadObject`, `CopyObject` (`StorageClass: DEEP_ARCHIVE`), `DeleteObject` |
| Archive a folder | `ListObjectsV2` (all pages), then the above per file, `DeleteObject` per placeholder |
| Status in the list | `ListObjectsV2` with `OptionalObjectAttributes: ["RestoreStatus"]` |
| Retrieve | `HeadObject`, `RestoreObject` (`Days: 7`, `Tier: Bulk`), a `POST ?restore` (allowed by the files bucket's CORS) |
| Unarchive | `HeadObject` ×2, `CopyObject`, `DeleteObject` |
| Browse and download once available | Storage Browser's own handlers |

### IAM for the pipeline

No new resource type, so no `ci/iam/*-policy.json` change. The foundation pipeline already applies
the bucket's lifecycle configuration (`FoundationBuckets`: `s3:PutLifecycleConfiguration`) and the
boundary policy's new version; the app pipeline already writes the role policy (`AppRoles`).

### Deploy order

1. `aws-shared-infra` (the mapper accepts `archive`, the identity pool maps the `archive` tag),
   then `"archive": true` in SSM `/access` for the people who should see Archived.
2. Foundation (the boundary must allow `Archived/*` and `s3:RestoreObject` first, plus the
   lifecycle rule).
3. The app stack (the role's new statements, the web app).

### Limits and quotas

| Limit | Value | Effect |
|---|---|---|
| Single `CopyObject` | 5 GB | files over 5 GB can't be archived or unarchived from the app; do it in the console or CLI |
| Bulk retrieval | up to about 48 hours | the list says Retrieving… until then |
| Retrieved copy | 7 days | after that the file shows Archived again; retrieve again |
| `ListObjectsV2` page | 1,000 | every page is followed |

### Observability

- **In the app:** each view's summary lists reasons; the list's statuses show what S3 reports.
- **Error codes:** `InvalidObjectState` (a read or copy of a file that isn't retrieved; the UI
  hides those actions), `AccessDenied` (boundary or role statements missing, or no write on the
  original place), `RestoreAlreadyInProgress` (treated as success).

### Cost

Costs relative to the other classes, as in ADR 0013 and ADR 0022:
- **Deep Archive storage** is the cheapest S3 class, far below Intelligent-Tiering.
- **About 40 KB of overhead per object** (about 8 KB billed at Standard rates and 32 KB at Deep
  Archive rates), so archiving tiny files costs more than leaving them. The app doesn't refuse
  them, to keep the rule simple.
- **180-day minimum:** an object deleted (unarchived) earlier is billed for the rest of its 180
  days. Unarchive's confirmation warns when a selected copy may be younger.
- **Bulk retrieval:** a small per-GB and per-request charge, plus the temporary copy at Standard
  rates for its 7 days. Retrieve always confirms first.
- **Archive's leftover:** the original's noncurrent version stays at the original key, in its old
  class, for 30 days (`expire-noncurrent-versions`), so a file is briefly stored twice.
- **Unarchive's leftover:** the archived version stays noncurrent in Deep Archive for 30 days, the
  same undo window as the rest of the bucket. It still counts toward the 180-day minimum.
- **Requests:** `COPY` into Deep Archive is billed at Deep Archive's higher PUT rate.

### Inspect and operate

```bash
aws s3api list-objects-v2 --bucket family-drive-files-<account> --prefix "Archived/" --optional-object-attributes RestoreStatus --query "Contents[].[Key,StorageClass,RestoreStatus]"
```

```bash
aws s3api head-object --bucket family-drive-files-<account> --key "Archived/Global/<path>" --query "{class: StorageClass, restore: Restore}"
```

```bash
aws s3api get-bucket-lifecycle-configuration --bucket family-drive-files-<account> --query "Rules[?ID=='deep-archive-archived-folder']"
```

**Retrieve by hand** (for example a file over 5 GB):

```bash
aws s3api restore-object --bucket family-drive-files-<account> --key "Archived/Global/<path>" --restore-request '{"Days":7,"GlacierJobParameters":{"Tier":"Bulk"}}'
```

## 7. Limits and failure modes

| Situation | Message |
|---|---|
| Archive: a file is already archived under that name | "A file with this name is already archived at `<key>`." |
| Archive: clash check fails | "Couldn't check `<key>` (…). The file wasn't touched." |
| Archive: copy fails | "Couldn't archive it (…). The file wasn't touched." |
| Archive: copied, original not removed | "Archived, but the original couldn't be removed (…), so it's in both places." |
| Folder can't be listed | "Couldn't list the folder (…). Nothing was archived." (or retrieved, unarchived) |
| Some files in a folder fail | "N of M files weren't archived." with up to three reasons; placeholders kept |
| Retrieve: not in deep storage | "It isn't in deep storage, so there's nothing to retrieve." |
| Retrieve: already being retrieved / available | a note, not an error: "Already being retrieved." / "Already retrieved, available until …" |
| Retrieve: S3 refuses | "Couldn't ask for it (…)." |
| Unarchive: not retrieved | "Retrieve it first (up to 48 hours)." |
| Unarchive into another person's folder / `Global/` without write | the same reasons as Restore ([deleted-folder.md](deleted-folder.md#7-limits-and-failure-modes)) |
| Unarchive: a file is already there | "A file with this name is already at `<key>`." |
| Unarchive: copy back fails | "Couldn't unarchive it (…). It's still in Archived." |
| Unarchive: copied, not removed | "Unarchived, but couldn't be removed from Archived (…), so it's in both places." |
| Files over 5 GB | Archive and Unarchive fail with S3's copy error |
| Tab closed mid-operation | Each file is copy-then-remove, so it's in one place or both, never lost; re-run |

## 8. Testing

- **Unit tests:** `npm test --prefix web`:
  - `archive.test.ts`: key mapping, Archive (copy into Deep Archive before remove, the clash
    refusal, folders, partial failures), Retrieve (request shape, skip notes, folders, failures),
    Unarchive (never overwrites, write check, not-yet-retrieved files, the archived version left
    noncurrent behind a delete marker),
    wording and the early-deletion warning;
  - `archiveStatus.test.ts`: states, the listing wrapper, Download disabled, the note;
  - `locationPolicy.test.ts`: the `archived` rows (with and without `archive`, someone else's
    personal part), `shownWhere`/`hiddenHere`;
  - `access.test.ts`: the `archive` claim;
  - `driveStorage.test.ts`, `s3Storage.test.ts`: the storage operations (#128).
- **Playground:** `/playground.html?view=drive`: Archived shows files in all three states; Archive
  a file from the shared drive, Retrieve it (ready after about 5 s, then **Refresh**), Unarchive
  it. Archive a file from **My files** to see the warning. `&access=read%2Barchive` shows all of
  `Archived/` read-only, with Download only; `&access=write` (no `archive`) hides Archived.
- **Manual:** the "Archived folder" items in
  [deployment.md's end-to-end checklist](../deployment.md#end-to-end-test-checklist).

## 9. Decisions and history

- [ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md): the Archived folder in Deep Archive; no Delete inside it.
- [ADR 0024](../adr/0024-one-archived-folder-behind-an-archive-flag.md): one Archived folder behind the `archive` flag; who can do what (#208).
- [ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md): still holds outside `Archived/`.
- [ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md): the copy-then-remove pattern Archive follows.
- [ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md): no backend; the status lives on the object.
- Tickets: #125 (tracker), #126 (ADR, glossary), #127 (location, IAM, Home), #128 (drive storage), #129 (Archive), #130 (status), #131 (Retrieve), #132 (Unarchive), #133 (this doc), #208 (one folder, `archive` flag).
