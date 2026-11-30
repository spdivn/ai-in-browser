export interface Shown {
  x: number;
  y: number;
  reducedMotion: boolean;
  /** How long the cursor takes to get there: act after this. */
  wait: number;
}

/**
 * Injected via chrome.scripting.executeScript: must stay self-contained.
 * `point` glides the cursor to viewport coordinates in a straight line (to follow a drag).
 * Returns a promise only when the page has to be scrolled to the element first.
 */
export function overlayShow(
  label: string,
  ref: string | null,
  click: boolean,
  title: string,
  point: { x: number; y: number; ms: number } | null = null,
  /** Label of the Stop button; null hides it. */
  stop: string | null = null,
  /** Theme colors for the frame and the pill; null keeps the current ones. */
  colors: [string, string] | null = null,
): Shown | Promise<Shown> {
  const HOST_ID = "cib-agent-overlay";
  const TAG = "cib-agent-overlay";
  const TTL_MS = 20_000;
  let host = document.getElementById(HOST_ID) as HTMLElement | null;
  if (host && (!host.shadowRoot || host.localName !== TAG)) {
    host.remove();
    host = null;
  }
  if (!host) {
    host = document.createElement(TAG);
    host.id = HOST_ID;
    const important: [string, string][] = [
      ["all", "initial"],
      ["display", "block"],
      ["position", "fixed"],
      ["inset", "0"],
      ["pointer-events", "none"],
      ["z-index", "2147483647"],
      ["opacity", "1"],
      ["transition", "opacity .3s"],
    ];
    for (const [prop, value] of important) host.style.setProperty(prop, value, "important");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
<style>
  :host, * { pointer-events: none !important; }
  .frame { position: fixed; inset: 0; box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--c2, #8957e5) 85%, transparent), inset 0 0 28px color-mix(in srgb, var(--c2, #8957e5) 35%, transparent); }
  .frame::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 4px; background: linear-gradient(90deg,var(--c1, #6e40c9),var(--c2, #8957e5),var(--c1, #6e40c9)); }
  .pill { position: fixed; width: max-content; max-width: calc(100vw - 16px); top: 0; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px;
    padding: 10px 20px 12px; border-radius: 0 0 14px 14px; background: linear-gradient(135deg,var(--c1, #6e40c9),var(--c2, #8957e5));
    color: #fff; font: 600 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 4px 16px color-mix(in srgb, var(--c1, #6e40c9) 45%, transparent); }
  .pill .stop { pointer-events: auto !important; border: 0; border-radius: 8px; padding: 4px 10px; background: #fff;
    color: var(--c1, #6e40c9); font: inherit; cursor: pointer; }
  .pill .stop[hidden] { display: none; }
  .pill.waiting { background: #9a4d00; }
  .pill.waiting .stop { color: #9a4d00; }
  .pill svg { width: 22px; height: 22px; overflow: visible; animation: bob 1.6s ease-in-out infinite; }
  .cursor[hidden] { display: none; }
  .cursor { position: fixed; left: 0; top: 0; will-change: transform; }
  .cursor svg { transform-origin: 3px 2px; }
  .cursor.click svg { animation: press .18s ease-in-out var(--arrive, 0ms); }
  @keyframes press { 50% { transform: scale(.8); } }
  .cursor svg { width: 22px; height: 22px; display: block; filter: drop-shadow(0 1px 2px rgba(0,0,0,.35)); }
  .label { position: absolute; left: 18px; top: 22px; white-space: nowrap; padding: 4px 10px; border-radius: 10px;
    background: var(--c2, #8957e5); color: #fff; font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
  .cursor.click::after { content: ""; position: absolute; left: -14px; top: -14px; width: 28px; height: 28px; border-radius: 50%;
    border: 2px solid var(--c2, #bf8bff); opacity: 0; animation: ripple .5s ease-out var(--arrive, 0ms); }
  @keyframes ripple { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
  @keyframes bob { 50% { transform: translateY(-2px); } }
  @media (prefers-reduced-motion: reduce) { .pill svg, .cursor.click svg, .cursor.click::after { animation: none; } }
</style>
<div class="frame" aria-hidden="true"></div>
<div class="pill" role="status">
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 6.4V4M2.4 11.6v3.8M21.6 11.6v3.8"/>
    <circle cx="12" cy="2.8" r="1.3" fill="currentColor" stroke="none"/>
    <rect x="4.2" y="6.6" width="15.6" height="12.9" rx="4.6"/>
    <rect x="7.4" y="10.2" width="3.3" height="4.3" rx="1.65" fill="currentColor" stroke="none"/>
    <rect x="13.3" y="10.2" width="3.3" height="4.3" rx="1.65" fill="currentColor" stroke="none"/>
    <path d="M10 16.9h4"/>
  </svg>
  <span class="title"></span>
  <button type="button" class="stop" hidden></button>
</div>
<div class="cursor" aria-hidden="true">
  <svg viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" style="fill: var(--c2, #8957e5)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>
  <span class="label"></span>
</div>`;
    root.querySelector<HTMLButtonElement>(".stop")!.addEventListener("click", (e) => {
      // Only a real click: the page must not be able to stop (or fake) it.
      if (e.isTrusted) void chrome.runtime.sendMessage({ type: "stop" });
    });
    document.documentElement.append(host);
  }
  const h = host;
  clearTimeout(Number(h.dataset.hideTimer));
  delete h.dataset.hideTimer;
  h.style.setProperty("opacity", "1", "important");
  // Self-destruct if the service worker stops driving it (SW restart, extension reload).
  clearTimeout(Number(h.dataset.ttlTimer));
  h.dataset.ttlTimer = String(
    setTimeout(() => {
      h.style.setProperty("opacity", "0", "important");
      h.dataset.hideTimer = String(setTimeout(() => h.remove(), 300));
    }, TTL_MS),
  );
  if (colors) {
    h.style.setProperty("--c1", colors[0]);
    h.style.setProperty("--c2", colors[1]);
  }
  const root = host.shadowRoot!;
  root.querySelector(".pill")?.classList.remove("waiting");
  // Without a target element the action goes in the top pill: a lone cursor would look like a click.
  root.querySelector(".title")!.textContent = ref ? title : `${title} · ${label}`;
  root.querySelector(".label")!.textContent = label;
  const stopEl = root.querySelector<HTMLButtonElement>(".stop")!;
  stopEl.hidden = !stop;
  stopEl.textContent = stop;

  const reducedMotion = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // Nobody watches a background tab, and its animation frames are paused: jump there.
  const animated = !reducedMotion && document.visibilityState !== "hidden";
  const refs = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs;
  const found = ref ? refs?.get(ref) : undefined;
  const el = found && found.isConnected && found.getAttribute("data-cib-ref") === ref ? found : undefined;
  const cursor = root.querySelector<HTMLElement>(".cursor")!;
  cursor.hidden = !ref && !point;

  /** Moves the fake cursor to the target point or element. */
  const move = (): Shown => {
    let x = point?.x ?? Math.round(window.innerWidth / 2);
    let y = point?.y ?? Math.round(window.innerHeight * 0.6);
    if (!point && el) {
      const r = el.getBoundingClientRect();
      x = Math.round(r.left + r.width / 2);
      y = Math.round(r.top + r.height / 2);
    }
    // The position outlives the overlay (screenshots and idle time remove it): the pointer never teleports.
    const memory = window as unknown as { __cibCursor?: { x: number; y: number } };
    const from = memory.__cibCursor ?? { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
    const dx = x - from.x;
    const dy = y - from.y;
    const distance = Math.hypot(dx, dy);
    // Longer trips take longer, but not proportionally, like a hand (Fitts).
    const duration = animated && !cursor.hidden && distance > 1 ? (point?.ms ?? Math.round(Math.min(700, 180 + 110 * Math.log2(1 + distance / 40)))) : 0;
    cursor.getAnimations?.().forEach((a) => a.cancel());
    cursor.style.transform = `translate(${x}px, ${y}px)`;
    if (duration && cursor.animate) {
      // A slight arc, and minimum-jerk speed: slow start, fast middle, gentle arrival.
      const bend = point ? 0 : Math.min(60, distance * 0.12) * (dx >= 0 ? 1 : -1);
      const cx = from.x + dx / 2 - (dy / distance) * bend;
      const cy = from.y + dy / 2 + (dx / distance) * bend;
      const steps = Math.max(2, Math.ceil(duration / 16));
      const frames = Array.from({ length: steps + 1 }, (_, i) => {
        const time = i / steps;
        const s = time * time * time * (10 - 15 * time + 6 * time * time);
        const px = (1 - s) * (1 - s) * from.x + 2 * (1 - s) * s * cx + s * s * x;
        const py = (1 - s) * (1 - s) * from.y + 2 * (1 - s) * s * cy + s * s * y;
        return { transform: `translate(${px}px, ${py}px)` };
      });
      // Transform animations run on the compositor: every display frame, even while the page is busy.
      cursor.animate(frames, { duration, easing: "linear" });
    }
    if (!cursor.hidden) memory.__cibCursor = { x, y };
    cursor.style.setProperty("--arrive", `${duration}ms`);
    cursor.classList.remove("click");
    void cursor.offsetWidth; // restart the press and ripple animations
    if (click) cursor.classList.add("click");
    // A short press before the page reacts.
    return { x, y, reducedMotion, wait: duration ? duration + (click ? 90 : 40) : 0 };
  };

  if (point || !el) return move();
  const box = el.getBoundingClientRect();
  const inView = box.top >= 0 && box.left >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth;
  if (inView || !animated) {
    if (!inView) el.scrollIntoView?.({ block: "center", inline: "nearest" });
    return move();
  }
  el.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "smooth" });
  // Aim only once the element stops moving (or after a second).
  return new Promise((resolve) => {
    const deadline = Date.now() + 1000;
    let last = Number.NaN;
    let still = 0;
    /** Waits for the page to stop scrolling before moving the cursor. */
    const tick = () => {
      const top = el.getBoundingClientRect().top;
      still = top === last ? still + 1 : 0;
      last = top;
      if (still >= 4 || Date.now() > deadline) resolve(move());
      else setTimeout(tick, 16);
    };
    tick();
  });
}

/** Injected: relabels the pill of a visible overlay while Copilot waits for the user. */
export function overlayWaiting(title: string): void {
  const root = document.getElementById("cib-agent-overlay")?.shadowRoot;
  if (!root) return;
  root.querySelector(".title")!.textContent = title;
  root.querySelector(".pill")!.classList.add("waiting");
}

/**
 * Injected via chrome.scripting.executeScript: must stay self-contained.
 * Resolves true if an overlay was removed; on immediate removal it resolves only after a fresh frame
 * has been painted (double rAF, with a timeout fallback when rAF is throttled) so screenshots are clean.
 */
export function overlayHide(immediate: boolean): Promise<boolean> {
  const host = document.getElementById("cib-agent-overlay") as HTMLElement | null;
  if (!host) return Promise.resolve(false);
  clearTimeout(Number(host.dataset.ttlTimer));
  if (!immediate) {
    host.style.setProperty("opacity", "0", "important");
    host.dataset.hideTimer = String(setTimeout(() => host.remove(), 300));
    return Promise.resolve(true);
  }
  clearTimeout(Number(host.dataset.hideTimer));
  host.remove();
  return new Promise((resolve) => {
    /** Resolves the wait once the cursor has arrived. */
    const done = () => resolve(true);
    setTimeout(done, 100);
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(done));
  });
}
