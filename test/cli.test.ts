import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatCliResult, runCli } from "../src/cli.ts";

const tempRoots: string[] = [];
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const hasBun = spawnSync("bun", ["--version"], { encoding: "utf8" }).status === 0;
const bunIt = hasBun ? it : it.skip;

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

describe("skill install CLI command", () => {
  it("installs into the project Claude skills directory", async () => {
    const tree = makeSkillTree();

    const result = (await runCli(["skill", "install", "--scope", "project", "--cwd", tree.nested, "--source", tree.root + "/SKILL.md"])) as {
      installed_path: string;
      skill_name: string;
    };

    expect(result.skill_name).toBe("t3-code-cli");
    expect(existsSync(result.installed_path)).toBe(true);
    expect(readFileSync(result.installed_path, "utf8")).toBe(tree.contents);
  });

  it("rejects invalid install scopes", async () => {
    await expect(runCli(["skill", "install", "--scope", "workspace"])).rejects.toThrow(/--scope/);
  });
});

describe("CLI help", () => {
  it("shows help for thread create before validating required flags", async () => {
    await expect(runCli(["thread", "create", "--help"])).resolves.toContain(
      "Usage: t3-code-cli thread create --project-id <id>",
    );
  });

  it("shows help for message send before validating required flags", async () => {
    await expect(runCli(["message", "send", "--help"])).resolves.toContain(
      "Usage: t3-code-cli message send --thread-id <id> --text <text>",
    );
  });
});

describe("Bun source entrypoint", () => {
  bunIt("shows help without loading node:sqlite", () => {
    const result = spawnSync("bun", ["run", "src/cli.ts", "--help"], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: t3-code-cli <resource> <action> [flags]");
    expect(result.stderr).not.toContain("node:sqlite");
  });

  bunIt("runs the documented source CLI flow through bun run dev", () => {
    const result = spawnSync("bun", ["run", "dev", "--", "--help"], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: t3-code-cli <resource> <action> [flags]");
  });
});
