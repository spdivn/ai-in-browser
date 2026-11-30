import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLog } from "../host/src/log";

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "log-"));
  file = path.join(dir, "hub.log");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("appendLog", () => {
  it("rotates to .1 when the file would pass the limit, replacing the old copy", () => {
    appendLog(file, "aaaa\n", 10);
    appendLog(file, "bbbb\n", 10);
    expect(fs.readFileSync(file, "utf8")).toBe("aaaa\nbbbb\n");
    appendLog(file, "cccc\n", 10);
    expect(fs.readFileSync(file, "utf8")).toBe("cccc\n");
    expect(fs.readFileSync(`${file}.1`, "utf8")).toBe("aaaa\nbbbb\n");
    appendLog(file, "dddd\n", 10);
    appendLog(file, "eeee\n", 10);
    expect(fs.readFileSync(`${file}.1`, "utf8")).toBe("cccc\ndddd\n");
    expect(fs.readFileSync(file, "utf8")).toBe("eeee\n");
  });

  it("never throws", () => {
    expect(() => appendLog(path.join(dir, "missing", "hub.log"), "x\n")).not.toThrow();
  });
});
