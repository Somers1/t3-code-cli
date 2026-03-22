import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatCliResult, runCli } from "../src/cli.ts";

const tempRoots: string[] = [];

function makeSkillTree(): { root: string; nested: string; contents: string } {
  const root = join(tmpdir(), `t3-code-cli-cli-${Math.random().toString(36).slice(2)}`);
  const nested = join(root, "workspace", "nested");
  const contents = "# CLI Skill\n\nRead me via the command.\n";
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, "SKILL.md"), contents, "utf8");
  tempRoots.push(root);
  return { root, nested, contents };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("skill get CLI command", () => {
  it("returns the nearest skill text from the current working directory", async () => {
    const tree = makeSkillTree();
    vi.spyOn(process, "cwd").mockReturnValue(tree.nested);

    await expect(runCli(["skill", "get"])).resolves.toBe(tree.contents);
  });

  it("honors the explicit --cwd override", async () => {
    const tree = makeSkillTree();
    vi.spyOn(process, "cwd").mockReturnValue(join(tmpdir(), "outside-the-tree"));

    await expect(runCli(["skill", "get", "--cwd", tree.nested])).resolves.toBe(tree.contents);
  });

  it("writes string results as raw text", () => {
    expect(formatCliResult("example skill text")).toBe("example skill text");
  });
});
