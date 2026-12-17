resource "aws_s3_bucket" "web" {
  bucket = "${var.project}-web-${local.account_id}"

  # Only holds the built SPA, so the app stack can be destroyed freely.
  force_destroy = true
}

# ACLs off: the bucket owner owns every object (issue #58). The default for new
# buckets, made explicit.
resource "aws_s3_bucket_ownership_controls" "web" {
  bucket = aws_s3_bucket.web.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Trivy AWS-0132 (KMS key) accepted: SSE-S3 is enough here, access is limited to admins and the pipeline roles (security assessment 2026-11, #12 decision).
# Accepted by the repository owner in #12 (2026-11-25), re-reviewed 2026-12-08.
#trivy:ignore:AWS-0132:exp:2027-06-01
resource "aws_s3_bucket_server_side_encryption_configuration" "web" {
  bucket = aws_s3_bucket.web.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_cloudfront_origin_access_control" "web" {
  name                              = "${var.project}-web"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Content Security Policy (issue #55). Amplify keeps the Cognito tokens in
# localStorage, so this limits what an injected script could load or where it
# could send them. Hosts are exact where they're known: the files bucket, this
# region's Cognito endpoints and the sign-in domain (auth.linhwas.dev), and the Google hosts the Drive
# import needs (CLAUDE.md lists them). 'unsafe-inline' is for styles only
# (Google sign-in and Picker inject them); scripts are 'self' plus Google.
# worker-src blob: is for the PDF.js and HEIC decoder workers (ADR 0026): no
# WebAssembly, so no 'wasm-unsafe-eval'.
locals {
  files_bucket_origin  = "https://${data.aws_s3_bucket.files.bucket_regional_domain_name}"
  cognito_login_origin = "https://${local.cognito_domain}"

  csp = join("; ", [
    "default-src 'self'",
    "script-src 'self' https://accounts.google.com https://apis.google.com",
    # Google Fonts: Roboto and Material Symbols (issue #13): CSS from fonts.googleapis.com, files from fonts.gstatic.com.
    "style-src 'self' 'unsafe-inline' https://accounts.google.com https://fonts.googleapis.com",
    join(" ", [
      "connect-src 'self'",
      local.files_bucket_origin,
      "https://cognito-idp.${var.region}.amazonaws.com",
      "https://cognito-identity.${var.region}.amazonaws.com",
      local.cognito_login_origin,
      "https://www.googleapis.com https://accounts.google.com",
    ]),
    "frame-src https://docs.google.com https://accounts.google.com",
    "img-src 'self' data: blob: ${local.files_bucket_origin}",
    "media-src 'self' blob: ${local.files_bucket_origin}",
    "font-src 'self' data: https://fonts.gstatic.com",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ])

  # Features the app never uses. Fullscreen stays allowed (videos).
  permissions_policy = join(", ", [
    "accelerometer=()",
    "browsing-topics=()",
    "camera=()",
    "display-capture=()",
    "geolocation=()",
    "gyroscope=()",
    "hid=()",
    "magnetometer=()",
    "microphone=()",
    "midi=()",
    "payment=()",
    "serial=()",
    "usb=()",
  ])
}

# Replaces Managed-SecurityHeadersPolicy with the same headers (HSTS,
# X-Frame-Options SAMEORIGIN, nosniff, strict-origin-when-cross-origin,
# X-XSS-Protection) plus the CSP and Permissions-Policy (issue #55). While
# var.csp_enforce is false the CSP is sent as Content-Security-Policy-Report-Only:
# browsers log violations in the console but block nothing.
resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${var.project}-security-headers"
  comment = "${var.project}: security headers, CSP and Permissions-Policy"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = true
    }

    content_type_options {
      override = true
    }

    frame_options {
      frame_option = "SAMEORIGIN"
      override     = true
    }

    xss_protection {
      protection = true
      mode_block = true
      override   = true
    }

    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }

    dynamic "content_security_policy" {
      for_each = var.csp_enforce ? [local.csp] : []

      content {
        content_security_policy = content_security_policy.value
        override                = true
      }
    }
  }

  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = local.permissions_policy
      override = true
    }

    dynamic "items" {
      for_each = var.csp_enforce ? [] : [local.csp]

      content {
        header   = "Content-Security-Policy-Report-Only"
        value    = items.value
        override = true
      }
    }
  }
}

data "aws_cloudfront_cache_policy" "caching_optimized" {
  name = "Managed-CachingOptimized"
}

# Trivy AWS-0011 (no WAF) accepted: a static SPA on a small budget, no paid WAF (constraint C-5; #12 decision).
# Trivy AWS-0013 (TLS minimum) accepted: the default cloudfront.net certificate can't raise it; a custom domain gets TLSv1.2_2021 (#12 decision).
# Both re-reviewed by the exp: date (docs/security/vulnerability-scanning.md).
# Accepted by the repository owner in #12 (2026-11-25), re-reviewed 2026-12-08.
#trivy:ignore:AWS-0011:exp:2027-06-01
#trivy:ignore:AWS-0013:exp:2027-06-01
resource "aws_cloudfront_distribution" "web" {
  enabled             = true
  comment             = "${var.project} web app"
  default_root_object = "index.html"
  price_class         = "PriceClass_200"

  # Custom domain (optional, foundation variable custom_domain via SSM): CloudFront then
  # answers on it with the ACM certificate below.
  aliases = local.custom_domain == null ? [] : [local.custom_domain]

  origin {
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_id                = "web-s3"
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  default_cache_behavior {
    target_origin_id           = "web-s3"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.caching_optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id
  }

  # SPA routing: a private S3 origin returns 403 for missing keys.
  custom_error_response {
    error_code            = 403
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 0
  }

  custom_error_response {
    error_code            = 404
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 0
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = local.custom_domain == null
    acm_certificate_arn            = local.custom_domain == null ? null : local.domain_inputs.certificate_arn
    ssl_support_method             = local.custom_domain == null ? null : "sni-only"
    minimum_protocol_version       = local.custom_domain == null ? null : "TLSv1.2_2021"
  }
}

# The custom domain's DNS: alias records to the distribution (IPv4 and IPv6),
# in the Route 53 zone from the foundation variable hosted_zone_id.
resource "aws_route53_record" "web" {
  for_each = local.custom_domain == null ? toset([]) : toset(["A", "AAAA"])

  zone_id = local.domain_inputs.hosted_zone_id
  name    = local.custom_domain
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.web.domain_name
    zone_id                = aws_cloudfront_distribution.web.hosted_zone_id
    evaluate_target_health = false
  }
}

data "aws_iam_policy_document" "web_bucket" {
  statement {
    sid       = "AllowCloudFrontRead"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.web.arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.web.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "web" {
  bucket = aws_s3_bucket.web.id
  policy = data.aws_iam_policy_document.web_bucket.json

  depends_on = [aws_s3_bucket_public_access_block.web]
}
