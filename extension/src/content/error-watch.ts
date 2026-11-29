/**
 * Runs in the page's own world (error events do not reach other worlds), only while the user keeps
 * "warn on page errors" on. It says that something failed, never what.
 */
const tell = () => document.dispatchEvent(new CustomEvent("cib-page-error"));
// Without capture: failed images and stylesheets do not reach here, only scripts that threw.
window.addEventListener("error", tell);
window.addEventListener("unhandledrejection", tell);

export {};
