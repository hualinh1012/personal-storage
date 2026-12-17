import { extensionOf } from "./fileInfo";

/*
 * HEIC/HEIF photos (iPhone's default format). Only Safari decodes them, so the
 * viewer converts one to JPEG in the browser when the <img> fails (PhotoView).
 * The decoder (heic-to's CSP build: libheif compiled to plain JavaScript, run
 * in a blob: worker, no WebAssembly or eval) is about 3 MB and loads only the
 * first time a HEIC photo needs converting.
 */

const HEIC_EXTENSIONS = new Set(["heic", "heif"]);
const HEIC_CONTENT_TYPES = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);

/** Whether a file is a HEIC/HEIF photo, by extension or stored content type. */
export function isHeic(file: { key: string; contentType?: string }): boolean {
  const extension = extensionOf(file.key);
  if (extension !== undefined && HEIC_EXTENSIONS.has(extension)) return true;
  const contentType = file.contentType?.split(";")[0].trim().toLowerCase();
  return contentType !== undefined && HEIC_CONTENT_TYPES.has(contentType);
}

/** Fetches a HEIC photo from its (pre-signed) URL and converts it to a JPEG. */
export async function decodeHeic(url: string, signal: AbortSignal): Promise<Blob> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const heic = await res.blob();
  const { heicTo } = await import("heic-to/csp");
  signal.throwIfAborted();
  return heicTo({ blob: heic, type: "image/jpeg", quality: 0.9 });
}
