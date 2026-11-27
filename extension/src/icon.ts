import { DEFAULT_THEME, iconColors, type ThemeSettings } from "./sidepanel/theme";

// The panel logo (#i-copilot in sidepanel.html), on the 24 grid.
const FACE = "M4 13.5c0-4.4 3.6-7.5 8-7.5s8 3.1 8 7.5V17c0 1.7-3.6 3-8 3s-8-1.3-8-3z";
const EYES: [number, number][] = [
  [6.5, 10],
  [13, 10],
];
const MOUTH = "M10 17.2h4";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Paints the logo: the theme gradient in a rounded square and the Copilot face on top. */
export function paintIcon(g: Ctx, size: number, theme: ThemeSettings): void {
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
  // Face centred, about 65% of the square wide.
  g.translate(64, 64);
  g.scale(5.2, 5.2);
  g.translate(-12, -13);
  g.strokeStyle = fg;
  // Thicker lines at toolbar size, or they fade into the gradient.
  g.lineWidth = size <= 32 ? 2.6 : 2;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.stroke(new Path2D(FACE));
  for (const [x, y] of EYES) {
    g.beginPath();
    g.roundRect(x, y, 4.5, 4, 1.6);
    g.stroke();
  }
  g.stroke(new Path2D(MOUTH));
  g.restore();
}

/** Repaints the toolbar icon in the theme colors. */
export async function applyActionIcon(theme: Partial<ThemeSettings> | undefined): Promise<void> {
  const t = { ...DEFAULT_THEME, ...theme };
  const imageData: Record<number, ImageData> = {};
  for (const n of [16, 24, 32, 48]) {
    const cv = new OffscreenCanvas(n, n);
    const g = cv.getContext("2d")!;
    paintIcon(g, n, t);
    imageData[n] = g.getImageData(0, 0, n, n);
  }
  await chrome.action.setIcon({ imageData });
}
