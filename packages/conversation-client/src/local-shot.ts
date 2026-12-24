/**
 * A picture of a page only the person can open, taken from a tab they pick or chosen from their files. It is redrawn as
 * a plain PNG in this page, which also drops what a camera or an editor wrote beside the pixels, and it goes nowhere
 * until the person attaches it.
 */

export type LocalShot =
  | { ok: true; file: File; width: number; height: number; digest: string }
  | { ok: false; refused: "cancelled" | "unreadable" | "blank" };

const MAX_EDGE = 2560;
/** A README takes 8 MiB of pictures in all, and this one has company. */
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_INPUT_BYTES = 40 * 1024 * 1024;
const FIRST_FRAME_MS = 5000;
/** A tab that starts being shared can redraw once around the browser's own “sharing” bar. */
const SETTLE_MS = 300;

export const canTakeFromScreen = (): boolean =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

function drawn(source: CanvasImageSource, width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot draw this picture");
  context.drawImage(source, 0, 0, width, height);
  return { canvas, context };
}

/** One flat colour is what a protected window or a page that has not drawn yet comes to. */
function isBlank(source: CanvasImageSource): boolean {
  const { data } = drawn(source, 64, 64).context.getImageData(0, 0, 64, 64);
  return data.every((value, index) => index % 4 === 3 || Math.abs(value - data[index % 4]!) < 4);
}

async function toShot(source: CanvasImageSource, width: number, height: number): Promise<LocalShot> {
  if (!width || !height) return { ok: false, refused: "unreadable" };
  if (isBlank(source)) return { ok: false, refused: "blank" };
  let scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  for (let attempt = 0; attempt < 5; attempt++, scale *= 0.7) {
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    const png = await drawn(source, size.width, size.height).canvas.convertToBlob({ type: "image/png" });
    if (png.size > MAX_BYTES) continue;
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await png.arrayBuffer()));
    const digest = "sha256:" + Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return { ok: true, file: new File([png], "dashboard.png", { type: "image/png" }), ...size, digest };
  }
  return { ok: false, refused: "unreadable" };
}

export async function shotFromFile(file: Blob): Promise<LocalShot> {
  if (file.size > MAX_INPUT_BYTES || !file.type.startsWith("image/") || file.type.startsWith("image/svg")) return { ok: false, refused: "unreadable" };
  let picture: ImageBitmap | undefined;
  try {
    picture = await createImageBitmap(file);
    return await toShot(picture, picture.width, picture.height);
  } catch {
    return { ok: false, refused: "unreadable" };
  } finally {
    picture?.close();
  }
}

/** One frame of the tab or window the person picks in the browser's own dialog. Sharing ends with that frame. */
export async function shotFromScreen(): Promise<LocalShot> {
  let stream: MediaStream;
  try {
    // The person comes back here to look at the picture, so the browser is asked not to move to the tab it shares.
    const Controller = (globalThis as { CaptureController?: new () => { setFocusBehavior?: (how: string) => void } }).CaptureController;
    const controller = Controller && new Controller();
    controller?.setFocusBehavior?.("no-focus-change");
    const options = { video: { displaySurface: "browser" }, audio: false, selfBrowserSurface: "exclude", ...(controller && { controller }) };
    stream = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);
  } catch {
    return { ok: false, refused: "cancelled" };
  }
  const video = document.createElement("video");
  try {
    video.muted = true;
    video.srcObject = stream;
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("No frame arrived")), FIRST_FRAME_MS);
      video.onloadeddata = () => { clearTimeout(late); resolve(); };
      video.play().catch(reject);
    });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    return await toShot(video, video.videoWidth, video.videoHeight);
  } catch {
    return { ok: false, refused: "unreadable" };
  } finally {
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
  }
}
