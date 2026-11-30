declare const __APP_VERSION__: string | undefined;

/** package.json version, injected by scripts/build.mjs; "dev" when not bundled (tests). */
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
