import fs from "node:fs";

export const LOG_MAX_BYTES = 1024 * 1024;

/** Appends a line; when the file would grow past `maxBytes` it becomes `<file>.1` (replacing the old one). Never throws. */
export function appendLog(file: string, line: string, maxBytes = LOG_MAX_BYTES): void {
  try {
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size > 0 && size + Buffer.byteLength(line) > maxBytes) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line);
  } catch {
    /* logging must never crash the host */
  }
}
