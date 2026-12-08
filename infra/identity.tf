# Family Drive's role for its signed-in users. The shared identity pool
# (aws-shared-infra, shared_signin.tf) hands it to tokens from this app's client
# (its var.apps[<project>].authenticated_role_name) and passes the ID-token
# claims email, global_access, personal, trash and archive as session tags,
# which the statements below match on. `email` keys the personal folder (by
# email rather than identity ID, so folders survive a new identity pool); the
# other four are the access level the shared pre token generation trigger adds
# from SSM /shared-infra/apps/family-drive/access.
data "aws_iam_policy_document" "authenticated_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"]

    principals {
      type        = "Federated"
      identifiers = ["cognito-identity.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "cognito-identity.amazonaws.com:aud"
      values   = [data.aws_cognito_identity_pool.shared.id]
    }

    condition {
      test     = "ForAnyValue:StringLike"
      variable = "cognito-identity.amazonaws.com:amr"
      values   = ["authenticated"]
    }
  }
}

resource "aws_iam_role" "authenticated" {
  name                 = "${var.project}-authenticated"
  assume_role_policy   = data.aws_iam_policy_document.authenticated_assume.json
  max_session_duration = 3600

  # Caps what this role can ever do (issue #53, infra/foundation/boundary.tf).
  # A statement below that the boundary doesn't also allow has no effect.
  permissions_boundary = local.permissions_boundary
}

data "aws_iam_policy_document" "authenticated" {
  # Everyone signed in can browse and download the shared drive.
  statement {
    sid       = "ListDriveFolder"
    actions   = ["s3:ListBucket"]
    resources = [data.aws_s3_bucket.files.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["Global/", "Global/*"]
    }
  }

  statement {
    sid       = "ReadDriveObjects"
    actions   = ["s3:GetObject"]
    resources = ["${data.aws_s3_bucket.files.arn}/Global/*"]
  }

  # Per-person access levels (issue #15, ADR 0010): the shared pre token
  # generation trigger sets the `global_access` and `personal` claims from SSM
  # /shared-infra/apps/family-drive/access, and the shared identity pool's
  # principal tag mapping passes them to STS as session tags. A missing tag
  # fails these conditions: read-only.
  statement {
    sid = "WriteDriveObjects"
    actions = [
      "s3:GetObjectVersion",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:AbortMultipartUpload",
      "s3:ListMultipartUploadParts",
    ]
    resources = ["${data.aws_s3_bucket.files.arn}/Global/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/global_access"
      values   = ["write"]
    }
  }

  # Earlier versions (ADR 0020): writers list a file's versions where they can
  # write, and restore one by copying it on top (GetObjectVersion above, plus
  # PutObject). Separate from ListDriveFolder, which readers hold too. Nothing
  # grants DeleteObjectVersion outside Deleted/, so history can't be erased.
  statement {
    sid       = "ListDriveVersions"
    actions   = ["s3:ListBucketVersions"]
    resources = [data.aws_s3_bucket.files.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["Global/", "Global/*"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/global_access"
      values   = ["write"]
    }
  }

  # Personal folders (ADR 0009): Personal/<email>/, where <email> is the
  # caller's `email` session tag (from the shared principal tag mapping), only
  # for people whose `personal` tag is "yes". "$$" keeps the IAM variable
  # literal instead of Terraform interpolation.
  statement {
    sid       = "ListOwnPersonalFolder"
    actions   = ["s3:ListBucket", "s3:ListBucketVersions"]
    resources = [data.aws_s3_bucket.files.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["Personal/$${aws:PrincipalTag/email}/", "Personal/$${aws:PrincipalTag/email}/*"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/personal"
      values   = ["yes"]
    }
  }

  statement {
    sid = "ManageOwnPersonalObjects"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:AbortMultipartUpload",
      "s3:ListMultipartUploadParts",
    ]
    resources = ["${data.aws_s3_bucket.files.arn}/Personal/$${aws:PrincipalTag/email}/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/personal"
      values   = ["yes"]
    }
  }

  # Deleted folder (issue #24, ADR 0011). Delete in the app moves a file to
  # Deleted/<its original path>, so anyone who can delete somewhere may *write*
  # the matching part of Deleted/, but not list or read it.
  statement {
    sid       = "MoveSharedFilesToDeleted"
    actions   = ["s3:PutObject"]
    resources = ["${data.aws_s3_bucket.files.arn}/Deleted/Global/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/global_access"
      values   = ["write"]
    }
  }

  statement {
    sid       = "MoveOwnPersonalFilesToDeleted"
    actions   = ["s3:PutObject"]
    resources = ["${data.aws_s3_bucket.files.arn}/Deleted/Personal/$${aws:PrincipalTag/email}/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/personal"
      values   = ["yes"]
    }
  }

  # Archived folder (ADR 0022, issue #208): one folder. Archive copies a file
  # to Archived/<its original path> in Deep Archive and deletes the original.
  # Everyone whose `archive` tag is "yes" lists and reads all of Archived/,
  # wherever its files came from (including other people's personal folders).
  # With `archive`, writers retrieve anything; archiving into and unarchiving out
  # of a part (copy in, or copy back and then delete the archived key) need
  # write on the original place, so a personal part only by its owner. Unarchive
  # leaves the archived version noncurrent, and the bucket's 30-day noncurrent
  # rule removes it (infra/foundation/files.tf), so it can be undone meanwhile.
  statement {
    sid       = "ListArchivedFolder"
    actions   = ["s3:ListBucket"]
    resources = [data.aws_s3_bucket.files.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["Archived/", "Archived/*"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/archive"
      values   = ["yes"]
    }
  }

  statement {
    sid       = "ReadArchivedObjects"
    actions   = ["s3:GetObject"]
    resources = ["${data.aws_s3_bucket.files.arn}/Archived/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/archive"
      values   = ["yes"]
    }
  }

  # Retrieve: for writers of the shared drive or of a personal folder (two
  # statements, since all of one statement's conditions must hold).
  statement {
    sid       = "RetrieveArchivedObjectsAsSharedWriter"
    actions   = ["s3:RestoreObject"]
    resources = ["${data.aws_s3_bucket.files.arn}/Archived/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/archive"
      values   = ["yes"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/global_access"
      values   = ["write"]
    }
  }

  statement {
    sid       = "RetrieveArchivedObjectsAsPersonalOwner"
    actions   = ["s3:RestoreObject"]
    resources = ["${data.aws_s3_bucket.files.arn}/Archived/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/archive"
      values   = ["yes"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/personal"
      values   = ["yes"]
    }
  }

  statement {
    sid = "ManageArchivedSharedObjects"
    actions = [
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = ["${data.aws_s3_bucket.files.arn}/Archived/Global/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/archive"
      values   = ["yes"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/global_access"
      values   = ["write"]
    }
  }

  statement {
    sid = "ManageOwnArchivedObjects"
    actions = [
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = ["${data.aws_s3_bucket.files.arn}/Archived/Personal/$${aws:PrincipalTag/email}/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/archive"
      values   = ["yes"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/personal"
      values   = ["yes"]
    }
  }

  # Only people whose `trash` tag is "yes" see Deleted/: they restore, delete
  # permanently (every version) and empty it. That includes files deleted from
  # other people's personal folders (accepted by the owner).
  statement {
    sid       = "ListDeletedFolder"
    actions   = ["s3:ListBucket", "s3:ListBucketVersions"]
    resources = [data.aws_s3_bucket.files.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["Deleted/", "Deleted/*"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/trash"
      values   = ["yes"]
    }
  }

  statement {
    sid = "ManageDeletedObjects"
    actions = [
      "s3:GetObject",
      "s3:DeleteObject",
      "s3:DeleteObjectVersion",
    ]
    resources = ["${data.aws_s3_bucket.files.arn}/Deleted/*"]

    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalTag/trash"
      values   = ["yes"]
    }
  }
}

resource "aws_iam_role_policy" "authenticated" {
  name   = "drive-access"
  role   = aws_iam_role.authenticated.id
  policy = data.aws_iam_policy_document.authenticated.json
}
