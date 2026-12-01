export const HOST_NAME = "dev.spdivn.ai_pilot";
/** Names the host was registered under by older versions: the installer and the uninstaller remove them. */
export const LEGACY_HOST_NAMES = ["com.github.copilot_in_browser"];
/** Product name shown to users (Store, notifications, toolbar). */
export const PRODUCT_NAME = "AI Pilot";
export const MCP_SERVER_NAME = "copilot-in-browser";
/** Set on the panel's copilot; the MCP server it spawns inherits it and says so to the hub. */
export const PANEL_ENV = "CIB_PANEL";
/** Set by each hub on its panel's copilot: the private socket of that hub, so with several browsers open a panel drives its own. */
export const SOCKET_ENV = "CIB_SOCKET";
/** Set by each hub on its panel's copilot: the panel's language, so the MCP server it spawns answers in it. */
export const LANG_ENV = "CIB_LANG";
/** ID pinned by the manifest "key" (unpacked builds and release zips). */
export const DEV_EXTENSION_ID = "cdlghmlokolpmlichmfgbddfbbhjomkf";
/** ID the Chrome Web Store assigned to the published extension; empty until it is published. */
export const STORE_EXTENSION_ID = "";
