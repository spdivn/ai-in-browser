import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isAgentName, listAgents } from "../host/src/agents";

describe("custom agents", () => {
  it("are listed from the user's folder, the project and plugins", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agents-"));
    const write = (file: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), "x");
    };
    write("home/agents/mio.agent.md");
    write("home/agents/bad name.md");
    write("home/installed-plugins/market/powers/agents/code-reviewer.md");
    write("work/.github/agents/qa.md");
    expect(listAgents(path.join(root, "work"), path.join(root, "home"))).toEqual(["mio", "powers:code-reviewer", "qa"]);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("have names that cannot break out of a command line", () => {
    for (const bad of ["a b", "a;rm -rf /", 'a"', "$(x)", "a&b", ""]) expect(isAgentName(bad), bad).toBe(false);
  });
});
