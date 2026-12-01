import { t } from "../i18n";
/** Before/after comparison of screenshots. Baselines stay on this machine, in the extension's cache. */
const CACHE = "cib-baselines";
/** JPEG noise and font smoothing stay under this per-channel difference. */
const THRESHOLD = 24;

/** The cache address under which a baseline is stored. */
const key = (name: string) => `https://baseline.invalid/${encodeURIComponent(name)}`;

/** Decodes a data URL into an image. */
const bitmap = async (dataUrl: string) => createImageBitmap(await (await fetch(dataUrl)).blob());

/** Saves a screenshot as the reference for later comparisons. */
export async function saveBaseline(name: string, dataUrl: string): Promise<void> {
  await (await caches.open(CACHE)).put(key(name), new Response(dataUrl));
}

/** The saved reference screenshot, if any. */
export const baselineOf = async (name: string): Promise<string | undefined> => (await (await caches.open(CACHE)).match(key(name)))?.text();

/** How many pixels differ, marking them in red over `data` (the newer image). Same size buffers. */
export function markDifferences(before: Uint8ClampedArray, data: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < data.length; i += 4) {
    const differs = [0, 1, 2].some((c) => Math.abs(before[i + c]! - data[i + c]!) > THRESHOLD);
    if (differs) {
      changed++;
      data.set([255, 0, 64, 255], i);
    }
  }
  return changed;
}

export interface Difference {
  /** Percentage of pixels that differ, over the area both images cover. */
  percent: number;
  sizes: string;
  /** JPEG data URL of the newer image with the differences in red. */
  image: string;
}

/** Compares two screenshots and returns how many pixels differ, with an image highlighting them. */
export async function compare(baseline: string, current: string): Promise<Difference> {
  const [a, b] = await Promise.all([bitmap(baseline), bitmap(current)]);
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  /** The pixels of an image over the compared area. */
  const pixels = (image: ImageBitmap) => {
    const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, width, height);
  };
  const before = pixels(a);
  const after = pixels(b);
  const changed = markDifferences(before.data, after.data);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(after, 0, 0);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 })).arrayBuffer());
  const same = a.width === b.width && a.height === b.height;
  return {
    percent: Math.round((changed / (width * height)) * 10000) / 100,
    sizes: same ? `${width}×${height}` : t("bg.sizesDiffer", { before: `${a.width}×${a.height}`, after: `${b.width}×${b.height}` }),
    image: `data:image/jpeg;base64,${btoa(Array.from(bytes, (x) => String.fromCharCode(x)).join(""))}`,
  };
}
