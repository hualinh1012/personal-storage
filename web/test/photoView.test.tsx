// @vitest-environment jsdom
/**
 * Photos in the viewer: shown as they are; a HEIC photo the browser can't
 * decode (anything but Safari) is converted to JPEG in the browser instead.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isHeic } from "../src/preview/heic";

const decodeHeic = vi.hoisted(() => vi.fn<(url: string, signal: AbortSignal) => Promise<Blob>>());
vi.mock("../src/preview/heic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/preview/heic")>()),
  decodeHeic,
}));
const { PhotoView } = await import("../src/preview/PhotoView");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("isHeic", () => {
  it("recognises HEIC and HEIF by extension, case-insensitively", () => {
    expect(isHeic({ key: "Global/IMG_0001.HEIC" })).toBe(true);
    expect(isHeic({ key: "Global/a.heif" })).toBe(true);
    expect(isHeic({ key: "Global/a.jpg" })).toBe(false);
    expect(isHeic({ key: "Global/heic" })).toBe(false);
  });

  it("recognises HEIC and HEIF by content type", () => {
    expect(isHeic({ key: "Global/photo", contentType: "image/heic" })).toBe(true);
    expect(isHeic({ key: "Global/photo", contentType: "image/heif-sequence; x=y" })).toBe(true);
    expect(isHeic({ key: "Global/photo", contentType: "image/jpeg" })).toBe(false);
  });
});

describe("PhotoView", () => {
  let container: HTMLDivElement;
  let root: Root;
  const createObjectURL = vi.fn(() => "blob:converted");
  const revokeObjectURL = vi.fn();
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    decodeHeic.mockReset();
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const img = () => container.querySelector("img");
  const failToDecodeNatively = () => act(() => img()!.dispatchEvent(new Event("error")));

  it("shows a photo from its URL and converts nothing when the browser can show it", () => {
    act(() => root.render(<PhotoView url="https://b/IMG.HEIC" file={{ key: "Global/IMG.HEIC" }} name="IMG.HEIC" />));
    expect(img()?.getAttribute("src")).toBe("https://b/IMG.HEIC");
    expect(img()?.getAttribute("alt")).toBe("IMG.HEIC");
    expect(decodeHeic).not.toHaveBeenCalled();
  });

  it("converts a HEIC photo the browser can't decode, and frees the copy when closed", async () => {
    decodeHeic.mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
    act(() => root.render(<PhotoView url="https://b/IMG.HEIC" file={{ key: "Global/IMG.HEIC" }} name="IMG.HEIC" />));
    failToDecodeNatively();
    expect(container.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Converting photo");
    expect(decodeHeic).toHaveBeenCalledWith("https://b/IMG.HEIC", expect.any(AbortSignal));
    await act(async () => {});
    expect(img()?.getAttribute("src")).toBe("blob:converted");
    expect(img()?.getAttribute("alt")).toBe("IMG.HEIC");
    act(() => root.unmount());
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:converted");
    root = createRoot(container);
  });

  it("says so, with Try again, when the conversion fails", async () => {
    decodeHeic.mockRejectedValueOnce(new Error("bad file"));
    act(() => root.render(<PhotoView url="https://b/a.heic" file={{ key: "Global/a.heic" }} name="a.heic" />));
    failToDecodeNatively();
    await act(async () => {});
    expect(container.textContent).toContain("This photo couldn't be shown");
    decodeHeic.mockResolvedValueOnce(new Blob(["jpeg"]));
    await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click());
    expect(decodeHeic).toHaveBeenCalledTimes(2);
    expect(img()?.getAttribute("src")).toBe("blob:converted");
  });

  it("stops converting when the viewer moves on, and shows nothing late", async () => {
    let resolve!: (b: Blob) => void;
    decodeHeic.mockReturnValue(new Promise<Blob>((r) => (resolve = r)));
    act(() => root.render(<PhotoView url="https://b/a.heic" file={{ key: "Global/a.heic" }} name="a.heic" />));
    failToDecodeNatively();
    const signal = decodeHeic.mock.calls[0][1];
    act(() => root.render(null));
    expect(signal.aborted).toBe(true);
    await act(async () => resolve(new Blob(["late"])));
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("leaves other photos the browser can't decode as they are", () => {
    act(() => root.render(<PhotoView url="https://b/x.jpg" file={{ key: "Global/x.jpg" }} name="x.jpg" />));
    failToDecodeNatively();
    expect(decodeHeic).not.toHaveBeenCalled();
    expect(img()?.getAttribute("src")).toBe("https://b/x.jpg");
  });
});
