# HEIC photos are converted to JPEG in the browser

Builds on [0001](0001-no-backend-browser-talks-to-s3.md).

iPhones save photos as HEIC by default, and only Safari decodes HEIC. Everywhere else the viewer
showed a broken-image box, so most of the family couldn't look at most of the family's photos
without downloading them.

## Decision

- **The viewer converts a HEIC photo to JPEG in the browser when the browser can't show it.** It
  tries the plain `<img>` first, so Safari stays as it was; when that fails on a `.heic`/`.heif` file
  (or `image/heic`/`image/heif` content type), it fetches the file from its presigned URL and converts
  it in memory (`web/src/preview/PhotoView.tsx`, `heic.ts`). Nothing is written to S3: the original
  stays the only copy.
- **The decoder is `heic-to`'s CSP build** (libheif compiled to plain JavaScript, LGPL-3.0), pinned
  exactly. It's about 3 MB (0.8 MB as CloudFront sends it, compressed) and loads as its own chunk the first time a photo needs converting.
- **No CSP change.** The CSP build uses no WebAssembly and no `eval`; it runs in a `blob:` worker,
  which `worker-src 'self' blob:` already allows. That was checked by converting a HEIC file under the
  production policy, with a control run that fails without `blob:` workers.

## Why

- No backend, as ADR 0001 requires: a Lambda making JPEG copies on upload would add a component,
  running cost, and copies to keep in step through Move, Delete, Restore and Archive.
- Converting at upload would change the family's originals and lose quality and metadata.
- The WebAssembly builds are smaller and faster, but need `'wasm-unsafe-eval'` in `script-src` on a
  page that holds the drive's AWS credentials. The plain-JavaScript build keeps the policy as it is.

## Consequences

- The first HEIC photo a browser converts downloads the decoder from CloudFront (about 0.8 MB compressed); converting a
  12-megapixel photo takes a second or more on a phone. The 50 MB preview limit still applies.
- The decoder needs `worker-src blob:`; removing it from the CSP breaks HEIC previews outside Safari.
- `heic-to` is LGPL-3.0. It's shipped unmodified as its own chunk, so it can be replaced on its own.
- Other formats a browser can't decode (a corrupt file, an exotic TIFF) still show the broken-image box.
