# The family's files. Private, encrypted, versioned (30-day recovery window),
# stored in Intelligent-Tiering without archive tiers (ADR 0013), except the
# Archived folder, which is in S3 Glacier Deep Archive (ADR 0022).
# CORS lives in the app stack because it depends on the CloudFront URL.

resource "aws_s3_bucket" "files" {
  bucket = "${var.project}-files-${local.account_id}"

  lifecycle {
    prevent_destroy = true
  }
}

# ACLs off: the bucket owner owns every object (issue #58). The default for new
# buckets, made explicit so an imported bucket can't differ.
resource "aws_s3_bucket_ownership_controls" "files" {
  bucket = aws_s3_bucket.files.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "files" {
  bucket                  = aws_s3_bucket.files.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Trivy AWS-0132 (KMS key) accepted: SSE-S3 is enough here, access is limited to admins and the pipeline roles (security assessment 2026-11, #12 decision).
# Accepted by the repository owner in #12 (2026-11-25), re-reviewed 2026-12-08.
#trivy:ignore:AWS-0132:exp:2027-06-01
resource "aws_s3_bucket_server_side_encryption_configuration" "files" {
  bucket = aws_s3_bucket.files.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "files" {
  bucket = aws_s3_bucket.files.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "files" {
  bucket = aws_s3_bucket.files.id

  # Versioning must exist before noncurrent-version rules are applied.
  depends_on = [aws_s3_bucket_versioning.files]

  # The 30-day recovery window. A delete leaves a delete marker over the file's
  # last version; once that version expires the marker is alone, and
  # expired_object_delete_marker removes it, so old keys don't pile up as
  # markers (Archive, Delete and Unarchive each leave one).
  rule {
    id     = "expire-noncurrent-versions"
    status = "Enabled"

    filter {}

    expiration {
      expired_object_delete_marker = true
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }

  # Auto-empty the Deleted folder (issue #25). Expiring a current version in a
  # versioned bucket only adds a delete marker, so the noncurrent expiration
  # and the delete-marker rule below finish the job: "deleted from trash"
  # should mean gone, not 30 more days under the bucket-wide rule above.
  rule {
    id     = "expire-deleted-folder"
    status = "Enabled"

    filter {
      prefix = "Deleted/"
    }

    expiration {
      days = var.deleted_retention_days
    }

    noncurrent_version_expiration {
      noncurrent_days = 1
    }
  }

  # S3 won't combine expired_object_delete_marker with expiration days in one rule.
  rule {
    id     = "remove-deleted-folder-delete-markers"
    status = "Enabled"

    filter {
      prefix = "Deleted/"
    }

    expiration {
      expired_object_delete_marker = true
    }
  }

  # Cheaper storage for the drive's files (issue #18, ADR 0013): current
  # versions move to Intelligent-Tiering, whose frequent, infrequent and
  # archive-instant tiers all serve reads at once. There is deliberately no
  # aws_s3_bucket_intelligent_tiering_configuration: that is what turns on the
  # Archive / Deep Archive Access tiers, where downloads, previews and Move
  # fail until a restore. Deleted/ is left out: its files are gone within
  # deleted_retention_days, before monitoring could pay for itself. Uploads and
  # copies land in STANDARD and move over on the next lifecycle run. S3 skips
  # objects under 128 KB, which Intelligent-Tiering would bill as frequent anyway.
  dynamic "rule" {
    for_each = toset(["Global/", "Personal/"])

    content {
      id     = "intelligent-tiering-${lower(trimsuffix(rule.value, "/"))}"
      status = "Enabled"

      filter {
        prefix = rule.value
      }

      transition {
        days          = 0
        storage_class = "INTELLIGENT_TIERING"
      }
    }
  }

  # The Archived folder (ADR 0022, issue #129). Archive copies files here with
  # storage class DEEP_ARCHIVE already; this is the backstop for anything that
  # lands under Archived/ in another class. Unarchive copies back to Global/ or
  # Personal/, where the Intelligent-Tiering rules above pick it up. Neither
  # Intelligent-Tiering rule matches Archived/: their prefixes are Global/ and Personal/.
  rule {
    id     = "deep-archive-archived-folder"
    status = "Enabled"

    filter {
      prefix = "Archived/"
    }

    transition {
      days          = 0
      storage_class = "DEEP_ARCHIVE"
    }
  }

  rule {
    id     = "abort-incomplete-multipart-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}
