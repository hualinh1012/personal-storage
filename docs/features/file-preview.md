# File preview

Clicking a file name opens it full screen in the **viewer**, a popup over the drive with
**Previous** / **Next** through the folder's files. A row's ⋮ → **View info** opens the **info
panel** beside the list instead: the file's details, **Open** and **Download**. This is the technical
reference for someone changing this code or infrastructure. It applies wherever the drive shows
files: `Global/`, personal folders, `Archived/` and `Deleted/`. In `Archived/`, a file opens only
once it's retrieved ([archived-folder.md](archived-folder.md)).

Keep this file in step with the code: change it in the same PR as any change to preview.

## 1. Purpose and user-facing behaviour

| Kind | Recognised by | Viewer |
|---|---|---|
| Photos | `image/*`, or `.jpg .jpeg .png .gif .webp .svg .bmp .tif(f) .ico .heic .heif .avif` | `<img>`, fitted to the screen; a HEIC photo the browser can't show is converted to JPEG first (below) |
| Videos | `video/*`, or `.mp4 .mov .webm .m4v .mkv .avi .wmv .flv .mpg .mpeg .3gp .ogv` | `<video>` with controls, streamed |
| Text | `text/*`, JSON/XML/CSV/YAML/TOML types, or `.txt .csv .log .json .xml .yaml .yml .ini .conf .cfg` | plain text on a white sheet |
| Markdown | `.md`, `.markdown`, or `text/markdown`, `text/x-markdown` | ours: formatted, with tables, checklists and strikethrough; raw HTML ignored; images shown as links |
| PDF | `.pdf` or `application/pdf` | ours: one page at a time with **Previous** / **Next** and "Page X of N" |
| Anything else | | "No preview for this type of file" and Download |

The type detection (left column) is still Storage Browser's, plus `registry.ts`; the viewers are
drawn by `FileViewer.tsx` (§5).

- **Size limit:** files over **50 MB** of any kind aren't previewed. The viewer says "File is too
  big to preview" and "Previews are available for files up to 50 MB. Download the file to open
  it.", with a download button.
- **The viewer** covers the screen. Its bar shows the name, size, date and position ("3 of 12"),
  **Download** and **Close**. **Previous** / **Next** (buttons at the sides, or ← and →) step
  through the files on the open page, skipping folders; **Esc** closes. Download is the row's own
  download handler (Storage Browser's, with its progress; the list hides the row's download
  button but keeps its handler), or the preview URL when the row has none. On a
  phone the arrows float over the file and Download shows its icon only.
- **Swiping (touch only):** on a phone, a one-finger swipe on the file moves to another one:
  left → Next, right → Previous. It counts at 50 px or more, or as a quick flick (20 px or more at
  0.3 px/ms), and only when clearly horizontal (|dx| > 1.5 × |dy|), so scrolling a text or Markdown
  file never changes file. The file follows the finger and snaps back when the swipe is too short
  (no animation under `prefers-reduced-motion`). On the first or last file it follows with
  resistance and snaps back. Mouse drags do nothing; the buttons and ← / → stay. **No swipe** when:
  two fingers are down (pinch) or the page is zoomed in (`visualViewport.scale > 1`, so a photo
  pans); it starts on a button, link or slider (the PDF's page **Previous** / **Next** included) or
  in the bottom 64 px of a video (its controls); or it starts inside something that can still
  scroll sideways that way (a wide Markdown table), until that reaches its edge. **A swipe on a PDF
  page changes file, not page: use the PDF's own Previous / Next for pages.** The info panel has
  no swipe, and there are no tap zones.
- **The info panel** (⋮ → View info, files only) sits beside the list like the old preview panel:
  name, folder, size, type and last modified, with **Open** (the viewer) and **Download**. On a
  phone it takes the whole width and **Close** returns to the list. It doesn't show the file.
- The PDF viewer loads the first time a PDF is opened ("Loading PDF viewer…").
- **HEIC photos** (iPhone's default) show as they are in Safari. Other browsers can't decode them,
  so the viewer converts the photo to JPEG in the browser: a spinner ("Converting photo") while it
  works, then the photo. The converter (about 0.8 MB to download) loads the first time a browser needs it; a
  phone takes a second or more for a 12-megapixel photo. If the conversion fails, the viewer says
  "This photo couldn't be shown" with **Try again**; Download always gets the original HEIC
  ([ADR 0026](../adr/0026-heic-photos-converted-in-the-browser.md)).
- Whether a video plays depends on the browser: `.mkv`, `.avi` and `.wmv` often don't. Those fall
  back to the browser's own video error.

## 2. S3 layout

Preview reads files where they are; it writes nothing.

- **Which viewer** comes from the object's key and its stored `Content-Type` (§4). The content
  type is whatever the upload set: the browser's guess for the file in Storage Browser uploads,
  Drive's MIME type or the export type for Google imports, `text/plain; charset=utf-8` after Edit.
  Generic types (`application/octet-stream`, `binary/octet-stream` and similar) are ignored and
  the extension decides.
- **Size** for the limit comes from a `HeadObject` just before previewing (or the listed size).
- **Versioning, lifecycle:** not involved; the current version is previewed. Intelligent-Tiering
  only uses tiers that serve reads at once, so previews work on any file outside `Archived/`
  ([ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md)).
- **`Archived/`** holds files in Glacier Deep Archive, which S3 serves only after a retrieval
  (`InvalidObjectState` before). The archive feature's `fileStatus` blocks opening and downloading
  such a file until it's retrieved: the name shows "Archived" or "Retrieving…" and doesn't open
  (`web/src/archive/feature.ts`, `web/src/fileList/FileTable.tsx`;
  [archived-folder.md](archived-folder.md), [ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md)).

## 3. Access control

Preview only reads, so it needs exactly what download needs. From
`aws_iam_role_policy.authenticated` in `infra/identity.tf`:

| Location | Statement | Grants |
|---|---|---|
| `Global/` | `ReadDriveObjects` | `s3:GetObject` on `Global/*`, everyone signed in |
| Own personal folder | `ManageOwnPersonalObjects` | `s3:GetObject` on `Personal/${aws:PrincipalTag/email}/*`, with `personal` = `yes` |
| `Archived/` | `ReadArchivedObjects` | `s3:GetObject` on `Archived/*`, with `archive` = `yes` (S3 serves the bytes only once retrieved) |
| `Deleted/` | `ManageDeletedObjects` | `s3:GetObject` on `Deleted/*`, with `trash` = `yes` |

`HeadObject` is authorised by `s3:GetObject`. A presigned URL carries the signer's permissions: it
works only for keys the signed-in person could read anyway, and only until it expires.

**What the UI hides versus what IAM enforces:** preview hides nothing by access level; a file that
is listed can be previewed. The 50 MB limit is a UI rule, not a permission.

### Safety rules for rendering

Files are uploaded by family members and rendered in every family member's browser, a page that
holds AWS credentials for the drive. So the viewers never run content from a file:

- **Markdown** (`MarkdownPreview.tsx`):
  - `skipHtml`: raw HTML in the file is dropped, never turned into elements;
  - react-markdown's default `urlTransform` removes `javascript:` and other unsafe link targets;
  - images become links (alt text, or "image") and are never loaded, so no tracking pixels;
  - links open in a new tab with `rel="noopener noreferrer"`;
  - `remark-gfm` only changes parsing (tables, checklists, strikethrough, autolinks) and adds no
    HTML pass-through.
  Keep all of these when touching the file; `web/test/markdownView.test.tsx` checks them.
- **PDF** (`PdfPreview.tsx`): PDF.js draws pages on a canvas. It doesn't run JavaScript embedded in
  PDFs; XFA forms (`enableXfa: false`), the text layer and the annotation layer (clickable links,
  form fields) are off.
- **Text:** shown as text by React, never as HTML.
- **Images:** an `<img>` element, so an SVG's scripts don't run. A converted HEIC photo is a JPEG
  the decoder drew, shown from a `blob:` URL; libheif runs in a worker and never touches the page.
- The pages are served with the `family-drive-security-headers` policy (`infra/web.tf`):
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, HSTS, and a Content Security
  Policy (#55) whose `img-src`, `media-src` and `connect-src` allow the files bucket's host, so the
  viewers load presigned URLs only from there; scripts only from the app and Google, no `eval`,
  `object-src 'none'`. It's report-only until `csp_enforce` is turned on.

## 4. Flows

### Opening a preview

```mermaid
sequenceDiagram
    actor U
    participant SB as Storage Browser (useFilePreview)
    participant R as registry.ts
    participant S3

    U->>SB: click a file name
    SB->>S3: HeadObject key (Amplify getProperties)
    S3-->>SB: size, Content-Type
    SB->>R: fileTypeResolver(file): extension, then content type
    alt our type (markdown, pdf)
        R-->>SB: type
    else nothing
        SB->>SB: built-in: content type (unless generic), then extension → image, video, text or none
    end
    SB->>R: maxFileSize(type) → 50 MB
    alt bigger
        SB-->>U: "File is too big to preview" + Download
    else
        SB->>SB: getUrl: presigned GET, Content-Disposition attachment, expires in 2 h (capped by the credentials)
        Note over SB: getUrl also does a HeadObject (validateObjectExistence)
        SB->>SB: FileViewer (FilePreview slot), in the viewer or the info panel
        alt our renderer (rendererResolver)
            R-->>SB: MarkdownPreview or PdfPreviewLazy, given the URL and file data
        else image, video or text
            SB->>SB: <img>, <video> or a fetched <pre>; anything else "No preview"
        end
    end
```

### What each viewer fetches

```mermaid
sequenceDiagram
    participant V as Viewer
    participant CF as CloudFront (SPA)
    participant S3

    alt image
        V->>S3: img src = presigned URL (no CORS needed)
    else HEIC the browser can't decode (img fails)
        V->>CF: first time only: lazy chunk (heic-to)
        V->>S3: fetch(presigned URL), CORS GET, whole file
        V->>V: blob: worker decodes, JPEG shown from a blob: URL
    else video
        V->>S3: video src, Range requests as it plays
    else text or Markdown
        V->>S3: fetch(presigned URL), CORS GET, whole file
        V->>V: render as text, or Markdown without HTML
    else PDF
        V->>CF: first PDF only: lazy chunk (react-pdf) and pdf.worker.min-HASH.mjs
        V->>S3: PDF.js fetches the bytes, CORS GET
        V->>V: worker parses, page drawn on a canvas
    end
```

**Why PDF fetches the bytes:** the presigned URL is generated with
`Content-Disposition: attachment` (Storage Browser does that for every preview). An `<img>` or
`<video>` ignores that header, but an `<iframe>` or `<embed>` would download the file instead of
showing it. So PDF.js fetches the bytes over CORS and draws the pages itself.

## 5. Code map

| Area | Files | Tests |
|---|---|---|
| Registry: extra types, resolver, size limit, wording | `web/src/preview/registry.ts` | `web/test/previewRegistry.test.ts` |
| Viewer props and entry shape | `web/src/preview/types.ts` | |
| Markdown viewer | `web/src/preview/MarkdownPreview.tsx` | `web/test/markdownView.test.tsx` |
| PDF viewer, lazy wrapper | `web/src/preview/PdfPreview.tsx`, `PdfPreviewLazy.tsx` | registry test checks the PDF library isn't loaded up front |
| Viewer popup and info panel (Storage Browser's `FilePreview` slot) | `web/src/preview/FileViewer.tsx`, `ViewerMessage.tsx`, `fileInfo.ts` (size, name, position) | `web/test/fileViewer.test.tsx` |
| Photos, and HEIC converted to JPEG (lazy `heic-to/csp`) | `web/src/preview/PhotoView.tsx`, `heic.ts` | `web/test/photoView.test.tsx` |
| Swipe between files: the rules (pure), the pointer-event hook | `web/src/preview/swipe.ts`, `useSwipe.ts` (wired in `FileViewer.tsx`) | `web/test/swipe.test.ts`, `fileViewer.test.tsx` |
| Viewer or info: which way an opened file shows, the page's files and their downloads | `web/src/driveHost/openFile.ts` (set by `fileList/FileTable.tsx`: name → viewer, ⋮ View info → info) | `fileViewer.test.tsx` |
| Wiring | `web/src/preview/feature.ts`: `filePreview: filePreviewConfig`, `displayText: previewDisplayText`, `components: { FilePreview: FileViewer }` | |
| Layout | `web/src/styles.css` (`.viewer*`, `.file-info*`, `__file-preview`, `.markdown-preview`, `.pdf-preview`, `.pdf-pager`, phone rules) | playground |
| Worker upload | `scripts/deploy.sh` (`.mjs` as `text/javascript`) | |
| Playground | `web/src/playground/Playground.tsx`, `samples.ts`, `sample.pdf`, `sample.heic` (in `mockDrive.ts`) | |

### `filePreviewConfig`

| Option | Value | Notes |
|---|---|---|
| `fileTypeResolver` | `resolvePreviewType()` | our types by extension first, then content type; `undefined` lets Storage Browser decide |
| `rendererResolver` | the entry's `renderer` | called by `FileViewer`; `undefined` falls back to its image, video or text viewer |
| `maxFileSize` | `min(entry.maxBytes ?? 50 MB, 50 MB)` | in **bytes**, although the library docs say KB; replaces Storage Browser's defaults (image 200 MB, video 2 GB, text 10 MB, other 200 MB) for every type |
| `urlOptions` | not set | Storage Browser's default: `expiresIn: 7200`, `validateObjectExistence: true` |

### Adding a new viewer type

1. Write the viewer in `web/src/preview/`, taking `FilePreviewProps` (`{ fileData: { key, size, contentType }, url }`).
   `url` is a short-lived presigned GET with `Content-Disposition: attachment`: `fetch` it, or use
   it as an `<img>`/`<video>` source, but don't put it in an `<iframe>`.
2. Render untrusted content safely: no raw HTML, no scripts, no remote loads (follow the Markdown
   rules above). Anything in an iframe must be sandboxed.
3. Add an entry to `PREVIEW_TYPES`: `type`, lower-case `extensions`, optional `contentTypes`, the
   `renderer`, and `maxBytes` if the viewer needs a lower limit (it can't raise the 50 MB cap).
4. If the viewer's library is big, load it with `React.lazy` like `PdfPreviewLazy.tsx`, and add a
   test like the registry's "doesn't load the PDF library" one.
5. If it needs a new kind of static file (as PDF.js needs `.mjs`), make sure `scripts/deploy.sh`
   uploads it with the right `Content-Type`.
6. If it fetches from anywhere but the files bucket, add that origin to the CSP (`local.csp` in
   `infra/web.tf`), and check the console for CSP reports on the deployed site.
7. Add tests in `web/test/`, a sample to the playground, and a line to deployment.md's checklist.

## 6. Configuration

| Kind | Name | Used for |
|---|---|---|
| Code constant | `MAX_PREVIEW_BYTES` = 50 MB | every type's limit |
| Code | `previewDisplayText.LocationDetailView.filePreview` | the too-big wording (keep it in step with the constant) |
| `config.json` | `filesBucket`, `region` | where `getUrl` signs for |
| Terraform | `dev_origin` | CORS origin for local `fetch` previews (empty in production) |

There are no SSM parameters or Google settings for preview.

## AWS

### Services and resources (all `ap-southeast-1`)

| Resource | Name | Terraform address | Stack |
|---|---|---|---|
| Files bucket | `family-drive-files-<account>` | `aws_s3_bucket.files` | `infra/foundation/` (retained) |
| CORS rule (for `fetch` previews) | | `aws_s3_bucket_cors_configuration.files` | `infra/` |
| Authenticated role policy | `family-drive-authenticated` / `drive-access` | `aws_iam_role_policy.authenticated` | `infra/` |
| Web bucket and CloudFront (serve the PDF.js chunk and worker) | `family-drive-web-<account>`, distribution `family-drive web app` | `aws_s3_bucket.web`, `aws_cloudfront_distribution.web` | `infra/` |

### API calls

| Call | Issued by |
|---|---|
| `HeadObject` (size and content type) | `getProperties` in Storage Browser's `useFilePreview` (`safeGetProperties`; a failure there is ignored) |
| `HeadObject` (existence) | `getUrl` with `validateObjectExistence: true` |
| Presigned `GetObject` (signed locally, no request) | `getUrl` with `contentDisposition: "attachment"`, `expiresIn: 7200` |
| `GetObject` | the browser: `<img>`, `<video>` (with `Range`), `fetch` (text, Markdown), PDF.js |
| `GET` on CloudFront | the PDF viewer chunk and worker, first time only |

### IAM for the pipeline

Nothing specific: the app pipeline's `WebBucket` and `CloudFront` statements deploy the SPA,
including the PDF.js files.

### Service configuration as deployed

- **CORS** (`infra/storage.tf`): `GET` from the site (and `dev_origin` while it is set for local
  development). Needed by the
  text, Markdown and PDF viewers, which `fetch` the presigned URL. Images and videos load without
  CORS.
- **Presigned URLs:** `response-content-disposition=attachment` in the query string; S3 returns
  that header.
- **Content types:** S3 returns the stored `Content-Type`; the viewer choice uses it (§4).
- **PDF.js worker:** Vite emits `pdf.worker.min-<hash>.mjs`. `scripts/deploy.sh` uploads every
  `.mjs` with `Content-Type: text/javascript` and `public,max-age=31536000,immutable`, because the
  CLI's guess for `.mjs` isn't JavaScript and browsers refuse to start a worker served with
  another type. CloudFront serves it with the stored type.

### Limits and quotas

| Limit | Value | Effect |
|---|---|---|
| Preview size | 50 MB, every type | larger files show the too-big message |
| Presigned URL | 2 hours requested; Amplify caps it at the credentials' expiry (at most 1 hour) | a preview left open past that fails on reload or retry; click the file again |
| Text and Markdown | whole file in memory as a string | fine at 50 MB, slow on phones near the top |
| PDF | whole file fetched before the first page | big scans take a while on mobile data |
| Video | streamed with range requests | starts quickly at any size up to 50 MB |

### Observability

- **In the viewer:** "This file couldn't be loaded" with **Try again** (HEAD or signing failed);
  "This file couldn't be loaded." for a text file; "Couldn't load this file. Try downloading it."
  (Markdown) and "Couldn't open this PDF. Try downloading it."
- **Browser devtools:**
  - `403 AccessDenied` on the presigned URL: no read permission, or the URL expired
    (`Request has expired`);
  - a CORS error on `fetch`: the site's origin isn't in the CORS rule (new CloudFront URL; re-run
    the app pipeline);
  - "Failed to load module script" or a MIME-type error for `pdf.worker…mjs`: it was uploaded
    without `text/javascript`.
- **S3 error codes:** `NoSuchKey` (deleted since listing), `InvalidObjectState` (an `Archived/` file not yet
  retrieved; the list blocks opening it, so this means its status was stale).

### Cost

Each preview is two `HEAD`s and one `GET` (about $0.0004 per 1,000 each in Singapore), plus S3
internet transfer for the bytes read (up to 50 MB; about $0.12/GB after the free tier). A video
reads only what's played. The PDF viewer adds roughly 1–2 MB of CloudFront transfer the first time
per browser, the HEIC converter about 0.8 MB (3 MB uncompressed), then they're cached. A converted HEIC photo is read
once more (the failed `<img>`, then the fetch), unless the browser cached the first read.

### Inspect and operate

What viewer a file will get, from its stored type:

```bash
aws s3api head-object --bucket family-drive-files-<account> --key "Global/<path>" --query "{type: ContentType, size: ContentLength, class: StorageClass}"
```

Fix a wrong content type (e.g. a Markdown file stored as `application/octet-stream` with no
`.md` extension) by copying it onto itself:

```bash
aws s3 cp "s3://family-drive-files-<account>/Global/<path>" "s3://family-drive-files-<account>/Global/<path>" --content-type "text/markdown" --metadata-directive REPLACE
```

Check the worker's content type on the site:

```bash
aws s3api list-objects-v2 --bucket family-drive-web-<account> --query "Contents[?ends_with(Key, '.mjs')].Key"
```

```bash
curl -sI "https://<cloudfront domain>/<worker key from above>" | grep -i content-type
```

## 7. Limits and failure modes

| Situation | What the viewer shows |
|---|---|
| File over 50 MB | "File is too big to preview" / "Previews are available for files up to 50 MB. Download the file to open it." + Download |
| Type with no viewer (`.docx`, `.zip`, …) | "No preview for this type of file" + Download |
| HEAD or signing fails (offline, credentials) | "This file couldn't be loaded" + Try again |
| HEIC the converter can't read (corrupt, or can't be fetched) | "This photo couldn't be shown" + Try again; Download still works |
| HEIC converter chunk fails to load (offline, old tab after a deploy) | "This photo couldn't be shown" + Try again; reload the page |
| Other image the browser can't decode (corrupt, exotic TIFF) | the browser's broken-image box; Download still works |
| Video codec not supported | the browser's video error; Download still works |
| Text file can't be fetched | "This file couldn't be loaded."; an empty file shows an empty sheet |
| Markdown can't be fetched | "Couldn't load this file. Try downloading it." |
| PDF corrupt, encrypted or can't be fetched | "Couldn't open this PDF. Try downloading it." |
| PDF viewer chunk fails to load (offline, old tab after a deploy) | React's lazy-load error; reload the page |
| Raw HTML or `javascript:` link in Markdown | dropped / link removed |
| Image in Markdown | shown as a link, not loaded |
| Wrong `Content-Type` stored | the wrong viewer, or none; fix as in "Inspect and operate" |

## 8. Testing

- **Unit tests:** `npm test --prefix web`:
  - `previewRegistry.test.ts`: Markdown and PDF by extension or content type, built-in types left
    to Storage Browser, the 50 MB limit in bytes for every type, the wording, PDF not loaded up front;
  - `markdownView.test.tsx`: formatting, GitHub tables and checklists, raw HTML never becomes
    elements, `javascript:` links dropped, images as links;
  - `fileViewer.test.tsx`: a name opens the viewer, ⋮ View info (files only) the info panel; the
    viewer's details, position, Previous/Next buttons and keys, Esc, Download (the row's or the
    URL), too big, no viewer, Try again; touch swipes call Next / Previous, and a mouse drag, a
    short or vertical move, a second finger, the edge files and swipes from buttons don't; the
    info panel's details and Open;
  - `photoView.test.tsx`: HEIC by extension or content type; a photo the browser shows isn't
    converted; a HEIC whose `<img>` fails is converted and the copy freed on close; a failed
    conversion offers Try again; leaving stops a conversion; other broken photos aren't converted;
  - `swipe.test.ts`: the swipe rules: 49 vs 50 px, flick speed and distance, the 1.5 ratio,
    direction, missing sides, drag resistance, the direction undecided below 10 px, scrollable
    elements at their edges. Not unit-tested (layout-dependent): the video's bottom 64 px, zoom
    and real scrolling; check those in the playground (phone width, touch emulation, `Global/photos`)
    and on real phones.
- **Playground:** `npm run dev --prefix web`, then `/playground.html` shows the Markdown and PDF
  viewers and the too-big message with sample files, no AWS needed. `?view=drive` opens files from
  the mock drive in the real viewer and info panel: `Global/linh/` has a photo, a video over 50 MB,
  a `.txt`, a `.md`, a PDF, a `.docx` and a real HEIC photo (`IMG_4821.HEIC`, converted outside Safari).
- **Manual:** the preview items in [deployment.md's end-to-end checklist](../deployment.md#end-to-end-test-checklist):
  a photo, an iPhone HEIC photo, a video, a `.txt`, a `.md`, a multi-page PDF, a `.docx` (no preview),
  a file over 50 MB.

## 9. Decisions and history

- [ADR 0002](../adr/0002-storage-browser-without-amplify-backend.md): Storage Browser, extended around its built-in parts.
- [ADR 0013](../adr/0013-files-in-intelligent-tiering-without-archive-tiers.md): no archive tiers, so previews work outside `Archived/`.
- [ADR 0022](../adr/0022-archived-folder-in-glacier-deep-archive.md): the Archived folder in Deep Archive; its files open only once retrieved.
- [ADR 0001](../adr/0001-no-backend-browser-talks-to-s3.md): no backend, so viewers run in the browser against presigned URLs.
- [ADR 0026](../adr/0026-heic-photos-converted-in-the-browser.md): HEIC photos converted to JPEG in the browser, with no CSP change.
- Tickets: #32 (this doc). The viewer popup and View info replaced the preview panel (owner's request, November 2026). Preview has no ADR of its own; its rules live in `registry.ts` and this doc.
