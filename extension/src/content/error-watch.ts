/**
 * Runs in the page's own world (error events do not reach other worlds), only while the user keeps
 * "warn on page errors" on. It says that something failed, never what.
 */
let telling = false;
/** Tells the extension's script that something failed. */
const tell = () => {
  // A page listening to our event and logging an error from there must not loop.
  if (telling) return;
  telling = true;
  document.dispatchEvent(new CustomEvent("cib-page-error"));
  telling = false;
};
// Capture: images, scripts and stylesheets that fail to load fire "error" on the element, which never bubbles.
window.addEventListener("error", tell, true);
window.addEventListener("unhandledrejection", tell);
// The price of counting console.error: DevTools shows this file as the line that logged.
const consoleError = console.error;
console.error = function (this: Console, ...args: unknown[]) {
  tell();
  return consoleError.apply(this, args);
};

export {};
