import { DEFAULT_THEME, iconColors, type ThemeSettings } from "./sidepanel/theme";

// The panel robot (.bot in sidepanel.html), on the 24 grid.
const OUTLINE = "M12 6.4V4M2.4 11.6v3.8M21.6 11.6v3.8";
const HEAD: [number, number, number, number, number] = [4.2, 6.6, 15.6, 12.9, 4.6];
const EYES: [number, number][] = [
  [7.4, 10.2],
  [13.3, 10.2],
];
const MOUTH = "M10 16.9h4";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Paints the logo: the theme gradient in a rounded square and the Copilot face on top, its eyes moved by `look` units. */
export function paintIcon(g: Ctx, size: number, theme: ThemeSettings, look = 0): void {
  const { from, to, fg } = iconColors(theme);
  g.save();
  g.scale(size / 128, size / 128);
  const grad = g.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0, from);
  grad.addColorStop(1, to);
  g.fillStyle = grad;
  g.beginPath();
  g.roundRect(0, 0, 128, 128, 30);
  g.fill();
  // Robot centred, about 75% of the square wide (antenna included).
  g.translate(64, 64);
  g.scale(4.6, 4.6);
  g.translate(-12, -11.5);
  g.strokeStyle = fg;
  // Thicker lines at toolbar size, or they fade into the gradient.
  g.lineWidth = size <= 32 ? 2.6 : 2;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.fillStyle = fg;
  g.stroke(new Path2D(OUTLINE));
  g.beginPath();
  g.roundRect(...HEAD);
  g.stroke();
  g.beginPath();
  g.arc(12, 2.8, 1.3, 0, Math.PI * 2);
  for (const [x, y] of EYES) g.roundRect(x + look, y, 3.3, 4.3, 1.65);
  g.fill();
  g.stroke(new Path2D(MOUTH));
  g.restore();
}

/** Draws the robot icon in the theme's colors at every toolbar size, with the eyes looking as asked. */
function iconImages(theme: Partial<ThemeSettings> | undefined, look: number): Record<number, ImageData> {
  const t = { ...DEFAULT_THEME, ...theme };
  const imageData: Record<number, ImageData> = {};
  for (const n of [16, 24, 32, 48]) {
    const cv = new OffscreenCanvas(n, n);
    const g = cv.getContext("2d")!;
    paintIcon(g, n, t, look);
    imageData[n] = g.getImageData(0, 0, n, n);
  }
  return imageData;
}

/** Repaints the toolbar icon in the theme colors. */
export async function applyActionIcon(theme: Partial<ThemeSettings> | undefined): Promise<void> {
  await chrome.action.setIcon({ imageData: iconImages(theme, 0) });
}

/** Where the eyes look in each frame while Copilot works: left, then right, with pauses in the middle. */
export const LOOK_FRAMES = [0, -1.2, -1.2, 0, 1.2, 1.2];
export const FRAME_MS = 350;

/** Cycles the frames while running; `stop()` shows the resting frame again. */
export class IconAnimator {
  private timer: ReturnType<typeof setInterval> | undefined;
  private frame = 0;

  /** `show` paints one frame, given where the eyes look. */
  constructor(private readonly show: (look: number) => void) {}

  /** Whether the eyes are moving. */
  running(): boolean {
    return this.timer !== undefined;
  }

  /** Starts moving the eyes; does nothing if they already move. */
  start(): void {
    if (this.timer) return;
    this.frame = 0;
    this.timer = setInterval(() => {
      this.frame = (this.frame + 1) % LOOK_FRAMES.length;
      this.show(LOOK_FRAMES[this.frame]!);
    }, FRAME_MS);
  }

  /** Stops the animation and puts the eyes back to the centre. */
  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.show(0);
  }
}

/** The toolbar icon with its eyes moved: frames are cached per theme, so a tick costs one setIcon. */
export function actionIconPainter(): { theme(theme: Partial<ThemeSettings> | undefined): void; show(look: number): void } {
  let current: Partial<ThemeSettings> | undefined;
  let cache = new Map<number, Record<number, ImageData>>();
  return {
    /** Uses new colors from the next frame on. */
    theme(theme) {
      current = theme;
      cache = new Map();
    },
    /** Sets the toolbar icon to one frame, drawing it only the first time. */
    show(look) {
      try {
        let images = cache.get(look);
        if (!images) cache.set(look, (images = iconImages(current, look)));
        chrome.action.setIcon({ imageData: images }).catch(() => {});
      } catch (e) {
        console.warn("setIcon non riuscito", e);
      }
    },
  };
}
