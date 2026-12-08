# Archived folder in S3 Glacier Deep Archive

> **Amended 2026-12-08 (conformance review).** Unarchive first shipped removing every version of
> the archived key, with `s3:DeleteObjectVersion` on `Archived/`. It now does what this ADR says:
> it deletes the key (a plain `DeleteObject`, leaving a delete marker), and the bucket-wide 30-day
> noncurrent expiry removes the archived version. `DeleteObjectVersion` is no longer granted on
> `Archived/`, so versioning is again the safety net there.

Files a person chooses to archive move to an **Archived folder**, `Archived/`, in S3 Glacier Deep Archive. **Archive** copies a file to `Archived/<original key>` with storage class `DEEP_ARCHIVE` and then deletes the original: `Global/a/b.jpg` becomes `Archived/Global/a/b.jpg`, and `Personal/<email>/x` becomes `Archived/Personal/<email>/x`. The original's version stays for 30 days, as with any delete. **Retrieve** calls `RestoreObject` with the `Bulk` tier and `Days: 7`. **Unarchive** works only on a retrieved file: it copies the file back to its original key and then deletes the archived key.

This partly supersedes [ADR 0013](0013-files-in-intelligent-tiering-without-archive-tiers.md). Its ban on Glacier classes now applies only outside `Archived/`. `Global/` and `Personal/` stay in Intelligent-Tiering with no archive tiers, and `Deleted/` stays in Standard.

## Why

- The drive is used mostly as an archive (brief §2), and Deep Archive is the cheapest S3 storage class. Costs are described relative to the other classes, as in ADR 0013.
- Archiving is opt-in. A person moves a file they know they won't open, so no normal read waits on it.
- This is a scoped exception to principle P8 ("cheapest option that never blocks a read"): Archived is the only place where reads wait.

## Why not …

- **Glacier for `Global/` and `Personal/`.** ADR 0013 still holds for them: a read would fail until restored, and Move and Delete would break.
- **Standard retrieval.** It costs more per restore than Bulk. Bulk takes up to about 48 hours and is the cheapest tier; a Standard tier (about 12 hours) may come later.
- **A restore flow with a backend.** ADR 0001 holds, so the restore flow needs no backend (see below).

## Restore flow without a backend

The browser calls `RestoreObject` with the person's own credentials. The status lives on the object: `x-amz-restore` from `HeadObject`, and `RestoreStatus` from `ListObjectsV2` with `OptionalObjectAttributes`. The app reads it whenever the folder is listed. There are no notifications, no queue and no database.

## Who can do what

> **Superseded by [ADR 0024](0024-one-archived-folder-behind-an-archive-flag.md)** (issue #208): one
> Archived folder, seen in full by everyone with the `archive` flag. The rules below are how it
> worked before.

- Readers of the shared drive see `Archived/Global/`. Owners with the `personal` flag see their own `Archived/Personal/<email>/`.
- Archive, Retrieve and Unarchive need write on the original location: `global_access` = `write`, or `personal` = `yes` for one's own folder.
- There is no new access flag and no new SSM key ([ADR 0010](0010-per-person-access-levels-in-ssm.md)).

## Consequences

- **180-day minimum.** A Deep Archive object deleted early is billed for the rest of its 180 days. Unarchive deletes the key, and the bucket-wide 30-day noncurrent expiry then removes it, so unarchiving early still costs up to 180 days.
- **Restored copies.** A Bulk restore lasts 7 days, and the restored copy is billed at Standard rates while it exists.
- **No Delete inside Archived in the UI.** A person unarchives first, then deletes as usual. IAM still lets writers delete under `Archived/`, because Unarchive needs `DeleteObject` (#127). Versioning is the safety net, as in [ADR 0006](0006-everyone-can-delete-versioning-is-the-safety-net.md) and [ADR 0010](0010-per-person-access-levels-in-ssm.md). Delete would fail anyway: S3 can't copy an archived object that hasn't been retrieved.
- **Tiny files are archived too.** Each Deep Archive object carries about 40 KB of billed overhead (about 8 KB at Standard rates and 32 KB at Deep Archive rates), which costs more than leaving a small file in place. The app does not refuse small files, to keep the rule simple; the feature doc (#133) states the cost.
- **Blocked reads.** Download, preview, Copy, Move and Delete of an archived file fail until it is retrieved, and the UI hides them (#130).
- **Lifecycle rules.** The Intelligent-Tiering and Deleted rules are scoped by prefix, so they never touch `Archived/`.
- **Where the rest is decided.** IAM changes are in #127, and whether the pipeline roles need new S3 actions is checked in #133. What Unarchive does when the original path is now taken is decided in #132.
