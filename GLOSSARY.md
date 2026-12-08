# Glossary

Family Drive's terms. Use them as written here in issues, code, tests and docs.

## Locations

A **location** is a top-level place in the files bucket that Storage Browser opens. Its
**kind** is how `web/src/locationPolicy.ts` classifies a prefix or key.

| Term | Kind | Prefix | Who can open it |
|---|---|---|---|
| **Shared drive** | `shared` | `Global/` | Everyone on the allowlist (reads); writers change it |
| **Personal folder** | `personal` | `Personal/<email>/` (lower-cased, ADR 0009) | Only its owner, with the `personal` flag |
| **Archived folder** | `archived` | `Archived/` (files keep their path: `Archived/Global/…`, `Archived/Personal/<email>/…`; ADR 0022, 0024) | One folder: people with the `archive` flag see all of it |
| **Deleted folder** | `deleted` | `Deleted/` (ADR 0011) | Only people with the `trash` flag |
| (anything else) | `other` | e.g. someone else's personal folder | Nobody, through the app |

_Avoid:_ "trash" or "bin" for the Deleted folder in UI text (the flag is named `trash`);
"home folder" for the personal folder (**Home** is Storage Browser's list of locations).

**Home**: Storage Browser's start screen listing the locations the person can read.

## Access

**Allowlist**: the emails allowed to sign in (SSM `/shared-infra/apps/family-drive/allowed_emails`, ADR 0003, 0023).

**Access level**: a person's set of **access flags** (SSM `/shared-infra/apps/family-drive/access`, ADR 0010, 0023).
Unlisted allowlisted people get read-only shared drive and nothing else.

| Flag | Claim / session tag | Grants |
|---|---|---|
| `global: "write"` | `global_access` = `write` | Write, move and delete in the shared drive |
| `personal: true` | `personal` = `yes` | A personal folder |
| `trash: true` | `trash` = `yes` | Sees and manages the Deleted folder |
| `archive: true` | `archive` = `yes` | Sees the whole Archived folder; archives, retrieves and unarchives where their write access allows (ADR 0024) |

**Roles**: names for people by the flags they have, as the product brief and the architecture
definition use them. A person can hold several. They are words for a set of flags, not stored anywhere.

| Role | Flags |
|---|---|
| **Reader** | On the allowlist, with no `global: "write"`: reads the shared drive only |
| **Writer** | `global: "write"` |
| **Folder owner** | `personal: true` |
| **Trash manager** | `trash: true` |
| **Archive holder** | `archive: true`; archiving and unarchiving also need write on the file's place, retrieving needs `global: "write"` or `personal: true` |

**Capabilities**: what the Location policy says a person can do in a location: `read`
(list, download), `write` (upload, create folder, copy into, import, edit), `move` (Move, and
Delete, which moves to the Deleted folder), `manageDeleted` (Restore, Delete permanently,
Empty Deleted), `restoreVersions` (list a file's earlier versions and restore one; exactly where
`write` is, never in the Deleted folder), `archive` (Archive a file; where `move` is, with the
`archive` flag), `retrieve` (Retrieve anywhere in the Archived folder, with `archive`, for anyone who
writes the shared drive or has a personal folder), `unarchive` (Unarchive in the Archived folder, where
an original place under the open folder is writable). Display only: IAM session tags are the boundary.

**Location policy**: `web/src/locationPolicy.ts`, the one browser-side mirror of the IAM
policy in `infra/identity.tf` (issue #38).

## Archiving

**Archive**: copy a file into the Archived folder in S3 Glacier Deep Archive, then delete the original (ADR 0022).

**Retrieve**: ask S3 to restore an archived file for 7 days (Bulk tier, about 48 hours). Until it is
retrieved, the file can't be downloaded, previewed, copied, moved or deleted.

**Unarchive**: copy a retrieved file back to its original place, then delete the archived copy. Its
version stays for 30 days, as with any delete.

_Avoid:_ "restore" for Retrieve, because **Restore** already means bringing a file back from the
Deleted folder or an earlier version; "Glacier", "cold storage" and "freeze" in UI text; "archive
tier" for the Archived folder, because Intelligent-Tiering's archive tiers are a different thing.

## Recovery

**Version**: an earlier state of a file kept by S3 versioning for 30 days after it's overwritten or
deleted (ADR 0006). Same bucket, same account.

**Backup copy**: a copy of a file outside the files bucket (another region or account), never read
by the app. **None exists today** (ADR 0018).

_Avoid:_ "backup" for versions or the Deleted folder: neither survives loss of the bucket.
