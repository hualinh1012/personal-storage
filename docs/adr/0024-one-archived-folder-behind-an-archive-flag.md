# One Archived folder, behind an `archive` flag

The Archived folder is **one** folder. Everyone with the new access flag `archive` sees all of it:
files archived from the shared drive and from every person's personal folder. Keys don't change:
a file still moves to `Archived/<original key>`, so `Archived/Global/…` and
`Archived/Personal/<email>/…` remain folders inside it, and Unarchive still knows where each file
goes back. This replaces the "Who can do what" section of
[ADR 0022](0022-archived-folder-in-glacier-deep-archive.md); the rest of ADR 0022 (Deep Archive,
Bulk retrieval, no backend, no Delete inside Archived) holds. Issue #208.

## Who can do what

| Action | Needs |
|---|---|
| See Archived (Home, the sidebar, list and read all of `Archived/`) | `archive` = `yes` |
| Archive a file | `archive` = `yes` and write on the file's place (`global_access` = `write` for `Global/`, `personal` = `yes` for one's own folder) |
| Retrieve any archived file | `archive` = `yes` and write somewhere (`global_access` = `write` or `personal` = `yes`) |
| Unarchive a file | `archive` = `yes` and write on its original place, so a personal file only by its owner |

Without `archive`, a person doesn't see the Archived folder and can't archive.

## Why

- The family wants one archive that the people who look after it can see in full, instead of one
  part per person that only its owner sees.
- **A flag, not "everyone"**: some people (for example read-only family members) shouldn't see
  files others archived from their personal folders. A flag in SSM `/access` is how every other
  per-person grant works ([ADR 0010](0010-per-person-access-levels-in-ssm.md)).
- **Keep the original key**: Unarchive needs the original place, and the key already holds it. No
  metadata, no clash handling between people, and no migration: files archived before this change
  are already where the new rules expect them. S3 can't copy a Deep Archive object without
  retrieving it first, so a migration would cost a retrieval per file.
- **Retrieve for writers, Unarchive for the owner**: retrieving changes nothing but adds a
  temporary readable copy, so anyone who looks after the archive may do it. Putting a file back
  writes into its original place, which IAM only lets its writers do.

## Consequences

- **Privacy:** a file archived from a personal folder becomes visible to everyone with `archive`,
  including the owner's email in its path. Archive's confirmation says so when a selected item is
  in a personal folder.
- **Listing `Archived/` itself is allowed** (with `archive`). The app no longer draws the Archived
  folder's top level from the Location policy; S3 lists it like any folder.
- **Adding the flag touches both repositories**: the Family Drive mapper and the identity pool's
  principal tags in `aws-shared-infra`, then IAM and the Location policy here
  ([checklist](../features/auth-and-access.md#id-token-claims-and-principal-tags)). Until the tag
  exists, nobody has `archive`, so the Archived folder disappears for everyone: deploy
  `aws-shared-infra` first, then set `"archive": true` for the people who should see it.
- **Retrieval costs:** more people can retrieve, and each retrieval is billed. Retrieve still
  always confirms first.
- With raw credentials, `archive` holders who write can still `DeleteObject` in the part of
  `Archived/` they can write (Unarchive needs it). Versioning is the safety net, as ADR 0022 says:
  the deleted version stays noncurrent for 30 days. Nobody holds `DeleteObjectVersion` there
  (corrected 2026-12-08, conformance review: it was granted until then).

## Why not …

- **Everyone signed in sees Archived.** Read-only people would see files archived from personal
  folders.
- **Flatten keys to `Archived/<name>`.** Unarchive would need the original key in object metadata,
  files from different people would clash on common names, and old files would need moving
  (a retrieval each).
- **Only the owner retrieves a personal file.** IAM can't tell whose file it is without a tag on
  the object, and retrieval doesn't expose anything `archive` holders can't already list.
