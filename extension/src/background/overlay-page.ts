/** Injected via chrome.scripting.executeScript: must stay self-contained. */
export function overlayShow(label: string, ref: string | null, click: boolean, title: string): { x: number; y: number } {
  const HOST_ID = "cib-agent-overlay";
  let host = document.getElementById(HOST_ID) as HTMLElement | null;
  if (host && !host.shadowRoot) {
    host.remove();
    host = null;
  }
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;opacity:1;transition:opacity .3s;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
<style>
  :host { all: initial; }
  .frame { position: fixed; inset: 0; box-shadow: inset 0 0 0 2px rgba(137,87,229,.85), inset 0 0 28px rgba(137,87,229,.35); }
  .frame::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 4px; background: linear-gradient(90deg,#6e40c9,#bf8bff,#6e40c9); }
  .pill { position: fixed; top: 0; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px;
    padding: 10px 20px 12px; border-radius: 0 0 14px 14px; background: linear-gradient(135deg,#6e40c9,#8957e5);
    color: #fff; font: 600 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 4px 16px rgba(110,64,201,.45); }
  .pill svg { width: 18px; height: 18px; animation: bob 1.6s ease-in-out infinite; }
  .cursor { position: fixed; left: 0; top: 0; transition: transform .45s cubic-bezier(.22,.8,.3,1); will-change: transform; }
  .cursor svg { width: 22px; height: 22px; display: block; filter: drop-shadow(0 1px 2px rgba(0,0,0,.35)); }
  .label { position: absolute; left: 18px; top: 22px; white-space: nowrap; padding: 4px 10px; border-radius: 10px;
    background: #8957e5; color: #fff; font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
  .cursor.click::after { content: ""; position: absolute; left: -14px; top: -14px; width: 28px; height: 28px; border-radius: 50%;
    border: 2px solid #bf8bff; opacity: 0; animation: ripple .5s ease-out .45s; }
  @keyframes ripple { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
  @keyframes bob { 50% { transform: translateY(-2px); } }
  @media (prefers-reduced-motion: reduce) { .cursor { transition: none; } .pill svg, .cursor.click::after { animation: none; } }
</style>
<div class="frame"></div>
<div class="pill">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 13.5c0-4.4 3.6-7.5 8-7.5s8 3.1 8 7.5V17c0 1.7-3.6 3-8 3s-8-1.3-8-3z"/>
    <rect x="6.5" y="10" width="4.5" height="4" rx="1.6"/><rect x="13" y="10" width="4.5" height="4" rx="1.6"/>
    <path d="M10 17.2h4"/>
  </svg>
  <span class="title"></span>
</div>
<div class="cursor">
  <svg viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#8957e5" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>
  <span class="label"></span>
</div>`;
    document.documentElement.append(host);
    const start = root.querySelector<HTMLElement>(".cursor")!;
    start.style.transform = `translate(${Math.round(window.innerWidth / 2)}px, ${Math.round(window.innerHeight / 2)}px)`;
  }
  clearTimeout(Number(host.dataset.hideTimer));
  delete host.dataset.hideTimer;
  host.style.opacity = "1";
  const root = host.shadowRoot!;
  root.querySelector(".title")!.textContent = title;
  root.querySelector(".label")!.textContent = label;

  let x = Math.round(window.innerWidth / 2);
  let y = Math.round(window.innerHeight * 0.6);
  const el = ref && /^e\d+$/.test(ref) ? document.querySelector(`[data-cib-ref="${ref}"]`) : null;
  if (el) {
    el.scrollIntoView?.({ block: "center", inline: "nearest" });
    const r = el.getBoundingClientRect();
    x = Math.round(r.left + r.width / 2);
    y = Math.round(r.top + r.height / 2);
  }
  const cursor = root.querySelector<HTMLElement>(".cursor")!;
  cursor.classList.remove("click");
  void cursor.offsetWidth; // restart the ripple animation
  if (click) cursor.classList.add("click");
  cursor.style.transform = `translate(${x}px, ${y}px)`;
  return { x, y };
}

/** Injected via chrome.scripting.executeScript: must stay self-contained. */
export function overlayHide(immediate: boolean): void {
  const host = document.getElementById("cib-agent-overlay") as HTMLElement | null;
  if (!host) return;
  if (immediate) {
    host.remove();
    return;
  }
  host.style.opacity = "0";
  host.dataset.hideTimer = String(setTimeout(() => host.remove(), 300));
}
