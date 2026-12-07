locals {
  account_id = data.aws_caller_identity.current.account_id
  # The custom domain when one is set (foundation variables, ADR 0014), else
  # the distribution's own address. Only one: CORS and config.json trust the
  # app at this origin alone, and aws-shared-infra's callback URLs for this app
  # must list it (check in shared_signin.tf).
  app_url = local.custom_domain == null ? "https://${aws_cloudfront_distribution.web.domain_name}" : "https://${local.custom_domain}"

  # Origins the app trusts: the site, plus the local dev server only when
  # dev_origin is set (issue #57).
  app_origins = concat([local.app_url], var.dev_origin == "" ? [] : [var.dev_origin])
}

# Header list follows the Storage Browser for S3 CORS requirements.
resource "aws_s3_bucket_cors_configuration" "files" {
  bucket = data.aws_s3_bucket.files.id

  cors_rule {
    allowed_origins = local.app_origins
    allowed_methods = ["GET", "PUT", "POST", "DELETE", "HEAD"]
    allowed_headers = ["*"]
    expose_headers = [
      "ETag",
      "x-amz-server-side-encryption",
      "x-amz-request-id",
      "x-amz-id-2",
      "x-amz-version-id",
      # Deep Archive status from HeadObject (#128): the browser hides both from the SDK otherwise.
      "x-amz-restore",
      "x-amz-storage-class",
    ]
    max_age_seconds = 3000
  }
}
