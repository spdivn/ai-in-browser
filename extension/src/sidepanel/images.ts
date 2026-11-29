import { t } from "../i18n";
import type { ImageData } from "../../../shared/protocol";

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_IMAGES = 5;
/** Without a canvas to shrink it, a larger image is refused. */
export const MAX_RAW_BYTES = 5 * 1024 * 1024;
/** Longest side sent to the model; larger images are scaled down. */
const MAX_SIDE = 1568;
/** Small enough to replay when the chat is resumed (Chrome caps host messages at 1 MB). */
const SHRINK_ABOVE_BYTES = 450 * 1024;

/** Encodes bytes as base64, in chunks to stay within the call stack. */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Downscales an image that is too large; null when the browser cannot. */
async function shrink(file: Blob): Promise<ImageData | null> {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const bmp = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size <= SHRINK_ABOVE_BYTES) return null;
    const canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
    const ctx = canvas.getContext("2d")!;
    // JPEG has no alpha: transparent areas would turn black.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    return { mimeType: "image/jpeg", data: toBase64(await out.arrayBuffer()) };
  } finally {
    bmp.close();
  }
}

/** Reads a pasted/dropped/picked image for the prompt, scaling down large ones. */
export async function readImage(file: File): Promise<ImageData> {
  if (!IMAGE_TYPES.includes(file.type)) throw new Error(t("image.type", { name: file.name }));
  // GIFs keep their animation frames only if sent as they are.
  const small = file.type === "image/gif" ? null : await shrink(file).catch(() => null);
  if (small) return small;
  if (file.size > MAX_RAW_BYTES) throw new Error(t("image.size", { name: file.name }));
  return { mimeType: file.type, data: toBase64(await file.arrayBuffer()) };
}

/** The data URL of an attached image. */
export const dataUrl = (img: { mimeType: string; data: string }) => `data:${img.mimeType};base64,${img.data}`;
