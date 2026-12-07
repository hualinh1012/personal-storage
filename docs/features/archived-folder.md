# Archived folder (Deep Archive)

Files a person knows they won't open for a long time can be **archived**: they move to
`Archived/<original path>` in S3 Glacier Deep Archive, the cheapest S3 storage class. An archived
file can't be read until it is **retrieved** (about 48 hours, then readable for 7 days), and can
then be **unarchived** back to where it was. This is the technical reference for someone changing
this code or infrastructure. The decision is
[ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md), which partly supersedes
[ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md). The work was
tracked in #125 (slices #126–#133).

Keep this file in step with the code: change it in the same PR as any change to the Archived folder.

## 1. Purpose and user-facing behaviour

**Everyone** sees **Archived** on Home and in the sidebar, between **My files** and **Deleted**.
Its top level shows the parts the person may open:
- `Global/`: files archived from the shared drive, for everyone who reads the shared drive;
- `Personal/<email>/`: their own archived files, only with a personal folder (`personal`).

**Writers** (`global_access` = `write` in the shared drive, `personal` = `yes` in their own folder):
- **Archive** in the ⋮ menu (and the selection toolbar) of the shared drive and their own folder,
  for files and folders. It always asks first: "Archive N items? Archived files take up to 48
  hours to retrieve, and are billed for at least 180 days." It ends with "N items archived." or
  the reasons some weren't.
- In `Archived/`, wherever they could write the original place: **Retrieve** and **Unarchive**.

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
- **The top level** (`Archived/` itself) is never listed in S3: IAM allows no listing there, since
  it would show every personal part's email. The app draws it from the Location policy
  (`archivedFolders()`).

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
| `expire-noncurrent-versions` | whole bucket | Noncurrent versions expire after 30 days, including the one Archive leaves at the original key |
| `abort-incomplete-multipart-uploads` | whole bucket | 7 days |

### What each action leaves behind

| After | At the original key | Under `Archived/` |
|---|---|---|
| **Archive** | a delete marker; the file's last version is noncurrent for 30 days (in its old class) | the archived copy, current, in Deep Archive |
| **Retrieve** | unchanged | the same object, plus a temporary readable copy (Standard rates) for 7 days |
| **Unarchive** | a new current version (Standard, then Intelligent-Tiering) | nothing: every version of the archived key is removed |

## 3. Access control

### Session tags

No new flag ([ADR 0010](../adr/0010-per-person-access-levels-in-ssm.md)): `global_access` and
`personal` decide who archives, retrieves and unarchives, exactly as they decide who writes the
original place ([auth-and-access.md](auth-and-access.md#id-token-claims-and-principal-tags)).

### IAM statements

From `aws_iam_role_policy.authenticated` in `infra/identity.tf`:

| Sid | Actions | Resource | Condition | Needed for |
|---|---|---|---|---|
| `ListArchivedSharedFolder` | `s3:ListBucket` | the bucket | `s3:prefix` like `Archived/Global/`, `Archived/Global/*` | showing `Archived/Global/`, statuses, Retrieve/Unarchive of folders |
| `ReadArchivedSharedObjects` | `s3:GetObject` | `Archived/Global/*` | none | `HeadObject` (status, clash check), download once retrieved, Unarchive's copy source |
| `ListArchivedSharedVersions` | `s3:ListBucketVersions` | the bucket | same prefixes; `global_access` = `write` | Unarchive finding every version to remove |
| `ManageArchivedSharedObjects` | `s3:PutObject`, `s3:RestoreObject`, `s3:DeleteObject`, `s3:DeleteObjectVersion` | `Archived/Global/*` | `global_access` = `write` | Archive's copy in, Retrieve, Unarchive's removal |
| `ListOwnArchivedFolder` | `s3:ListBucket`, `s3:ListBucketVersions` | the bucket | `s3:prefix` like `Archived/Personal/${aws:PrincipalTag/email}/…`; `personal` = `yes` | the same in your own part |
| `ManageOwnArchivedObjects` | `s3:GetObject`, `s3:PutObject`, `s3:RestoreObject`, `s3:DeleteObject`, `s3:DeleteObjectVersion` | `Archived/Personal/${aws:PrincipalTag/email}/*` | `personal` = `yes` | everything in your own part |
| `WriteDriveObjects`, `ManageOwnPersonalObjects` | `s3:PutObject`, `s3:DeleteObject`, … | `Global/*`, your own `Personal/…/*` | as before | Archive's removal of the original; Unarchive's copy back |

The permissions boundary `family-drive-boundary` (`infra/foundation/boundary.tf`) allows
`Archived/*` and `s3:RestoreObject`; it must be applied (foundation pipeline) before the app stack.

### What the UI hides versus what IAM enforces

| UI | Source | Enforced by |
|---|---|---|
| Home and the sidebar list Archived for everyone; its top level lists `Global/` and, with `personal`, your own part | `listDriveLocations()`, `archivedFolders()` (`web/src/locationPolicy.ts`), `archivedTopLevel()` (`web/src/archive/folderFeature.ts`) | the `ListArchived*` statements; nobody may list `Archived/` itself |
| Archive shown where the open folder has `archive` (exactly where `move` is) | `shownWhere("archive")`, checked by the ⋮ menu (`withPolicy`) | `ManageArchived*` `PutObject`, plus the write statements |
| Retrieve and Unarchive shown where the open folder has `manageArchived` | `shownWhere("manageArchived")`; `locationPolicy()` computes it for the open folder inside `Archived/` | `ManageArchived*` |
| No Upload, Create folder, Copy, Move, Edit or Delete in `Archived/` | `locationPolicy()` (kind `archived`: permissions `["get", "list"]`, no `write` or `move`) | `PutObject` is allowed (Archive needs it), so this is display only |
| Opening and Download blocked until a file is available | `fileStatus` and the `download` override in `web/src/archive/feature.ts` | S3 itself: `InvalidObjectState` |
| Unarchive refuses targets the person can't write, with a reason | `canWriteAt()`, `cantWriteMessage()` | the write statements |

Storage Browser's own `hide` only sees a location's permission strings, which can't tell a manager's
`Archived/Global/` from read-only `Global/` (both `get` + `list`). So our actions name the
capability they need (`shownWhere`), and the drive's ⋮ menu checks it against the open folder's
policy (#127).

With raw credentials a writer can still `DeleteObject`/`DeleteObjectVersion` under their part of
`Archived/` (Unarchive needs it); versioning is no backstop for `DeleteObjectVersion`. Accepted in
ADR 0022, like Delete permanently for trash managers.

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
                U->>S3: ListObjectVersions Prefix=archived key
                U->>S3: DeleteObject with VersionId, for each version of exactly that key
            end
        end
    end
    U-->>UV: N items unarchived, M not, with reasons
```

## 5. Code map

| Area | Files | Tests |
|---|---|---|
| Location kind `archived`, capabilities `archive` and `manageArchived`, Home order, top level | `web/src/locationPolicy.ts` (`ARCHIVED_PREFIX`, `locationPolicy`, `shownWhere`, `hiddenHere`, `archivedFolders`) | `web/test/locationPolicy.test.ts` |
| The ⋮ menu's policy check | `web/src/fileList/actionsStore.ts` (`withPolicy`), `ActionsMenu.tsx`; `composeFeatures().needs` in `web/src/driveHost/feature.ts` | `fileList.test.tsx`, `driveHost.test.tsx` |
| Top level listed without S3 (and for the pager) | `web/src/archive/folderFeature.ts` | `web/test/archivedFolder.test.ts` |
| Rules: archive, retrieve, unarchive (over the drive storage, `ArchiveOps`) | `web/src/archive/archive.ts`; reuses `eachFile`, `purge`, `cantWriteMessage` from `web/src/trash/trash.ts` | `web/test/archive.test.ts` |
| Actions and views (reuse the Deleted folder's batch view) | `web/src/archive/actions.ts`, `ArchiveViews.tsx`; `makeBatchView` in `web/src/trash/TrashViews.tsx` | `archive.test.ts` (wording) |
| Status per file, Download override, note | `web/src/archive/status.ts`, `web/src/archive/feature.ts` | `web/test/archiveStatus.test.ts` |
| Status in the list, blocked names | `fileStatus` in `web/src/driveHost/feature.ts` and `DriveView.tsx`; `web/src/fileList/FileTable.tsx`; `.file-status` in `web/src/styles.css` | `fileList.test.tsx` |
| S3 operations (copy with a storage class, retrieve, status) | `web/src/storage/s3Storage.ts`, `memoryStorage.ts` | `driveStorage.test.ts` (contract), `s3Storage.test.ts` |
| IAM, boundary, lifecycle | `infra/identity.tf`, `infra/foundation/boundary.tf`, `infra/foundation/files.tf` | `terraform validate`, the table test |
| Playground | `web/src/playground/mockDrive.ts` (files in all three states; a retrieval finishes after about 5 s) | |

## 6. Configuration

None of its own: no SSM key, no flag, no `config.json` key. The retrieval tier (`Bulk`) and days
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
| Unarchive | `HeadObject` ×2, `CopyObject`, `ListObjectVersions`, `DeleteObject` with `VersionId` |
| Browse and download once available | Storage Browser's own handlers |

### IAM for the pipeline

No new resource type, so no `ci/iam/*-policy.json` change. The foundation pipeline already applies
the bucket's lifecycle configuration (`FoundationBuckets`: `s3:PutLifecycleConfiguration`) and the
boundary policy's new version; the app pipeline already writes the role policy (`AppRoles`).

### Deploy order

1. Foundation (the boundary must allow `Archived/*` and `s3:RestoreObject` first, plus the
   lifecycle rule).
2. The app stack (the role's new statements, the web app).

### Limits and quotas

| Limit | Value | Effect |
|---|---|---|
| Single `CopyObject` | 5 GB | files over 5 GB can't be archived or unarchived from the app; do it in the console or CLI |
| Bulk retrieval | up to about 48 hours | the list says Retrieving… until then |
| Retrieved copy | 7 days | after that the file shows Archived again; retrieve again |
| `ListObjectsV2` / `ListObjectVersions` page | 1,000 | every page is followed |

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
    Unarchive (never overwrites, write check, not-yet-retrieved files, every version removed),
    wording and the early-deletion warning;
  - `archiveStatus.test.ts`: states, the listing wrapper, Download disabled, the note;
  - `archivedFolder.test.ts`: the top level without S3;
  - `locationPolicy.test.ts`: the `archived` rows, `shownWhere`/`hiddenHere`;
  - `driveStorage.test.ts`, `s3Storage.test.ts`: the storage operations (#128).
- **Playground:** `/playground.html?view=drive`: Archived shows files in all three states; Archive
  a file from the shared drive, Retrieve it (ready after about 5 s, then **Refresh**), Unarchive
  it. `&access=read` shows `Archived/Global/` read-only, with Download only.
- **Manual:** the "Archived folder" items in
  [deployment.md's end-to-end checklist](../deployment.md#end-to-end-test-checklist).

## 9. Decisions and history

- [ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md): the Archived folder in Deep Archive; who can do what; no Delete inside it.
- [ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md): still holds outside `Archived/`.
- [ADR 0011](../adr/0011-delete-moves-to-a-deleted-folder.md): the copy-then-remove pattern Archive follows.
- [ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md): no backend; the status lives on the object.
- Tickets: #125 (tracker), #126 (ADR, glossary), #127 (location, IAM, Home), #128 (drive storage), #129 (Archive), #130 (status), #131 (Retrieve), #132 (Unarchive), #133 (this doc).
