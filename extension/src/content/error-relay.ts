/** The other half of error-watch.ts, in the extension's world. A page could fake the event: it only counts. */
const MAX_PER_PAGE = 99;
let sent = 0;
document.addEventListener("cib-page-error", () => {
  if (sent++ < MAX_PER_PAGE) void chrome.runtime.sendMessage({ type: "page.error" }).catch(() => {});
});

export {};
