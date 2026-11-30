// Copies the package.json version into the extension manifest (run by `npm version`).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Copies the version of package.json into the extension manifest. */
export function syncVersion(root) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Chrome accepts only numeric versions (x.y.z), got "${version}"`);
  const manifestPath = path.join(root, "extension", "static", "manifest.json");
  const text = fs.readFileSync(manifestPath, "utf8");
  const field = /("version"\s*:\s*")[^"]*(")/;
  if (!field.test(text)) throw new Error(`No "version" field in ${manifestPath}`);
  // Replace in place to keep the file's formatting.
  fs.writeFileSync(manifestPath, text.replace(field, `$1${version}$2`));
  return version;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`manifest.json -> ${syncVersion(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."))}`);
}
