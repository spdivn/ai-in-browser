import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncVersion } from "../scripts/sync-version.mjs";

let root: string;

function setup(version: string, manifest: string) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sync-version-"));
  fs.mkdirSync(path.join(root, "extension", "static"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(root, "extension", "static", "manifest.json"), manifest);
}

const readManifest = () => fs.readFileSync(path.join(root, "extension", "static", "manifest.json"), "utf8");

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("syncVersion", () => {
  it("copies the package version into the manifest, keeping the rest of the file", () => {
    setup("1.2.3", '{\n  "name": "x",\n  "version": "0.1.0",\n  "key": "abc"\n}\n');
    expect(syncVersion(root)).toBe("1.2.3");
    expect(readManifest()).toBe('{\n  "name": "x",\n  "version": "1.2.3",\n  "key": "abc"\n}\n');
  });

  it("refuses versions Chrome cannot load", () => {
    setup("1.2.3-beta.1", '{ "version": "0.1.0" }');
    expect(() => syncVersion(root)).toThrow(/numeric/);
    expect(readManifest()).toBe('{ "version": "0.1.0" }');
  });

  it("fails when the manifest has no version", () => {
    setup("1.2.3", '{ "name": "x" }');
    expect(() => syncVersion(root)).toThrow(/No "version"/);
  });
});
