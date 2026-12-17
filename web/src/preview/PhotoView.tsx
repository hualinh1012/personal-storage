import { useEffect, useRef, useState } from "react";
import { decodeHeic, isHeic } from "./heic";
import { ViewerMessage } from "./ViewerMessage";

type PhotoState = { kind: "native" } | { kind: "converting" } | { kind: "ready"; src: string } | { kind: "failed" };

/**
 * A photo in the viewer, straight from its URL. When the browser can't decode a
 * HEIC photo (anything but Safari), it's converted to JPEG in the browser and
 * shown from memory instead. Key it by URL, so the next file starts afresh.
 */
export function PhotoView({ url, file, name }: { url: string; file: { key: string; contentType?: string }; name: string }) {
  const [state, setState] = useState<PhotoState>({ kind: "native" });
  const conversion = useRef<AbortController | null>(null);

  // Leaving the photo stops a conversion still running.
  useEffect(() => {
    const ref = conversion;
    return () => ref.current?.abort();
  }, []);

  // The converted copy lives in memory until the photo changes or closes.
  const converted = state.kind === "ready" ? state.src : undefined;
  useEffect(() => (converted ? () => URL.revokeObjectURL(converted) : undefined), [converted]);

  const convert = () => {
    conversion.current?.abort();
    const controller = new AbortController();
    conversion.current = controller;
    setState({ kind: "converting" });
    decodeHeic(url, controller.signal).then(
      (jpeg) => {
        if (!controller.signal.aborted) setState({ kind: "ready", src: URL.createObjectURL(jpeg) });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "failed" });
      },
    );
  };

  if (state.kind === "converting") return <div className="spinner viewer__spinner" role="status" aria-label="Converting photo" />;
  if (state.kind === "failed")
    return (
      <ViewerMessage icon="broken_image" title="This photo couldn't be shown" body="Download the file to open it.">
        <button type="button" className="outlined" onClick={convert}>
          Try again
        </button>
      </ViewerMessage>
    );
  const src = state.kind === "ready" ? state.src : url;
  // Other photos the browser can't decode keep its broken-image box, as before.
  const onError = state.kind === "native" && isHeic(file) ? convert : undefined;
  return <img className="viewer__media" src={src} alt={name} onError={onError} />;
}
