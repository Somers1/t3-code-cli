#!/usr/bin/env node

import { installClaudeSkill, readNearestSkillText } from "./skill.ts";

interface CommandHelp {
  usage: string;
  description: string;
  options?: string[];
}

const ROOT_HELP = [
  "Usage: t3-code-cli <resource> <action> [flags]",
  "",
  "Commands:",
  "  project list",
  "  project get",
  "  project create",
  "  project delete",
  "  thread list",
  "  thread get",
  "  thread create",
  "  thread delete",
  "  thread run",
  "  message send",
  "  skill get",
  "  skill install",
  "",
  "Run `t3-code-cli <resource> <action> --help` for command-specific help.",
].join("\n");

const COMMAND_HELP: Record<string, CommandHelp> = {
  "project list": {
    usage: "Usage: t3-code-cli project list [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "List projects.",
  },
  "project get": {
    usage:
      "Usage: t3-code-cli project get --project-id <id> [--include-deleted] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Fetch a project by id.",
    options: ["  --project-id <id>  Required."],
  },
  "project create": {
    usage:
      "Usage: t3-code-cli project create --workspace-root <path> [--title <text>] [--default-model <model>] [--scripts <json>] [--no-initial-thread] [--initial-thread-title <text>] [--initial-thread-model <model>] [--ensure-workspace-exists] [--live] [--local-only] [--timeout <ms>] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Create a project.",
    options: ["  --workspace-root <path>  Required."],
  },
  "project delete": {
    usage:
      "Usage: t3-code-cli project delete --project-id <id> [--timeout <ms>] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Delete a project.",
    options: ["  --project-id <id>  Required."],
  },
  "thread list": {
    usage:
      "Usage: t3-code-cli thread list [--project-id <id>] [--include-deleted] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "List threads.",
  },
  "thread get": {
    usage:
      "Usage: t3-code-cli thread get --thread-id <id> [--include-deleted] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Fetch a thread by id.",
    options: ["  --thread-id <id>  Required."],
  },
  "thread create": {
    usage:
      "Usage: t3-code-cli thread create --project-id <id> [--title <text>] [--model <model>] [--runtime-mode <mode>] [--interaction-mode <mode>] [--branch <name>] [--worktree-path <path>] [--live] [--local-only] [--timeout <ms>] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Create a thread in a project.",
    options: ["  --project-id <id>  Required."],
  },
  "thread delete": {
    usage:
      "Usage: t3-code-cli thread delete --thread-id <id> [--timeout <ms>] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Delete a thread.",
    options: ["  --thread-id <id>  Required."],
  },
  "thread run": {
    usage:
      "Usage: t3-code-cli thread run --thread-id <id> --text <text> [--message-id <id>] [--attachments <json>] [--provider <name>] [--model <name>] [--model-options <json>] [--provider-options <json>] [--assistant-delivery-mode <mode>] [--timeout <ms>] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Send a prompt and immediately run the thread.",
    options: ["  --thread-id <id>  Required.", "  --text <text>      Required."],
  },
  "message send": {
    usage:
      "Usage: t3-code-cli message send --thread-id <id> --text <text> [--run] [--message-id <id>] [--attachments <json>] [--provider <name>] [--model <name>] [--model-options <json>] [--provider-options <json>] [--assistant-delivery-mode <mode>] [--db <path>] [--server-url <url>] [--server-token <token>] [--prefer-server]",
    description: "Send a message to a thread.",
    options: ["  --thread-id <id>  Required.", "  --text <text>      Required."],
  },
  "skill get": {
    usage: "Usage: t3-code-cli skill get [--cwd <path>]",
    description: "Read the nearest SKILL.md.",
  },
  "skill install": {
    usage: "Usage: t3-code-cli skill install [--scope <user|project>] [--cwd <path>] [--source <path>] [--force]",
    description: "Install a Claude skill.",
  },
};

function parseArgs(argv: string[]): { positionals: string[]; flags: Record<string, string | boolean> } {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token?.startsWith("--")) {
      positionals.push(token ?? "");
      continue;
    }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
      continue;
    }
    flags[key] = next;
    index += 1;
  }
  return { positionals, flags };
}

function readStringFlag(flags: Record<string, string | boolean>, name: string, required = false): string | undefined {
  const value = flags[name];
  if (value === undefined) {
    if (required) {
      throw new Error(`Missing required flag --${name}`);
    }
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`Flag --${name} requires a value`);
  }
  return value;
}

function readJsonFlag(flags: Record<string, string | boolean>, name: string): unknown {
  const value = readStringFlag(flags, name);
  return value ? JSON.parse(value) : undefined;
}

function renderHelp(resource?: string, action?: string): string {
  if (!resource || !action) {
    return ROOT_HELP;
  }

  const command = COMMAND_HELP[`${resource} ${action}`];
  if (!command) {
    return ROOT_HELP;
  }

  const lines = [command.usage, "", command.description];
  if (command.options && command.options.length > 0) {
    lines.push("", "Options:", ...command.options);
  }
  return lines.join("\n");
}

export function formatCliResult(result: unknown): string | undefined {
  if (result === undefined) {
    return undefined;
  }
  if (typeof result === "string") {
    return result;
  }
  return `${JSON.stringify(result, null, 2)}\n`;
}

async function loadT3Code() {
  try {
    return (await import("./sdk.ts")).T3Code;
  } catch (error) {
    if ("Bun" in globalThis && error instanceof Error && error.message.includes("node:sqlite")) {
      throw new Error(
        "Bun cannot run database-backed source commands because it does not support `node:sqlite`. Use `bun run dev -- ...` for the source CLI, or build first and run `node dist/cli.mjs ...`.",
      );
    }
    throw error;
  }
}

async function createSdk(flags: Record<string, string | boolean>) {
  const T3Code = await loadT3Code();
  return new T3Code(readStringFlag(flags, "db") ?? undefined, {
    server_url: readStringFlag(flags, "server-url"),
    server_token: readStringFlag(flags, "server-token"),
    prefer_server: flags["prefer-server"] === true ? true : undefined,
  });
}

function assertSupportedSourceRuntime(): void {
  if ("Bun" in globalThis) {
    throw new Error(
      "Bun cannot run database-backed source commands because it does not support `node:sqlite`. Use `bun run dev -- ...` for the source CLI, or build first and run `node dist/cli.mjs ...`.",
    );
  }
}

export async function runCli(argv: string[]): Promise<unknown> {
  const { positionals, flags } = parseArgs(argv);
  const [resource, action] = positionals;

  if (flags.help === true) {
    return renderHelp(resource, action);
  }

  if (resource === "project" || resource === "thread" || resource === "message") {
    assertSupportedSourceRuntime();
  }

  if (resource === "project" && action === "list") {
    const sdk = await createSdk(flags);
    return sdk.projects.list();
  }
  if (resource === "project" && action === "get") {
    const sdk = await createSdk(flags);
    return sdk.projects.get(readStringFlag(flags, "project-id", true) as string, {
      include_deleted: flags["include-deleted"] === true,
    });
  }
  if (resource === "project" && action === "create") {
    const sdk = await createSdk(flags);
    return sdk.projects.create({
      workspace_root: readStringFlag(flags, "workspace-root", true) as string,
      title: readStringFlag(flags, "title"),
      default_model: readStringFlag(flags, "default-model"),
      scripts: readJsonFlag(flags, "scripts") as unknown[] | undefined,
      create_initial_thread: flags["no-initial-thread"] === true ? false : true,
      initial_thread_title: readStringFlag(flags, "initial-thread-title"),
      initial_thread_model: readStringFlag(flags, "initial-thread-model"),
      ensure_workspace_exists: flags["ensure-workspace-exists"] === true,
      live: flags.live === true ? true : flags["local-only"] === true ? false : undefined,
      timeout: readStringFlag(flags, "timeout") ? Number(readStringFlag(flags, "timeout")) : undefined,
    });
  }
  if (resource === "project" && action === "delete") {
    const sdk = await createSdk(flags);
    return sdk.projects.delete(readStringFlag(flags, "project-id", true) as string, {
      timeout: readStringFlag(flags, "timeout") ? Number(readStringFlag(flags, "timeout")) : undefined,
    });
  }
  if (resource === "thread" && action === "list") {
    const sdk = await createSdk(flags);
    return sdk.threads.list({
      project_id: readStringFlag(flags, "project-id"),
      include_deleted: flags["include-deleted"] === true,
    });
  }
  if (resource === "thread" && action === "get") {
    const sdk = await createSdk(flags);
    return sdk.threads.get(readStringFlag(flags, "thread-id", true) as string, {
      include_deleted: flags["include-deleted"] === true,
    });
  }
  if (resource === "thread" && action === "create") {
    const sdk = await createSdk(flags);
    return sdk.projects.open(readStringFlag(flags, "project-id", true) as string).threads.create({
      title: readStringFlag(flags, "title"),
      model: readStringFlag(flags, "model"),
      runtime_mode: readStringFlag(flags, "runtime-mode"),
      interaction_mode: readStringFlag(flags, "interaction-mode"),
      branch: readStringFlag(flags, "branch"),
      worktree_path: readStringFlag(flags, "worktree-path"),
      live: flags.live === true ? true : flags["local-only"] === true ? false : undefined,
      timeout: readStringFlag(flags, "timeout") ? Number(readStringFlag(flags, "timeout")) : undefined,
    });
  }
  if (resource === "thread" && action === "delete") {
    const sdk = await createSdk(flags);
    return sdk.threads.open(readStringFlag(flags, "thread-id", true) as string).delete({
      timeout: readStringFlag(flags, "timeout") ? Number(readStringFlag(flags, "timeout")) : undefined,
    });
  }
  if (resource === "message" && action === "send") {
    const sdk = await createSdk(flags);
    return sdk.threads.open(readStringFlag(flags, "thread-id", true) as string).messages.send(
      readStringFlag(flags, "text", true) as string,
      {
        run: flags.run === true,
        message_id: readStringFlag(flags, "message-id"),
        attachments: readJsonFlag(flags, "attachments") as unknown[] | undefined,
        provider: readStringFlag(flags, "provider"),
        model: readStringFlag(flags, "model"),
        model_options: readJsonFlag(flags, "model-options") as Record<string, unknown> | undefined,
        provider_options: readJsonFlag(flags, "provider-options") as Record<string, unknown> | undefined,
        assistant_delivery_mode: readStringFlag(flags, "assistant-delivery-mode"),
      },
    );
  }
  if (resource === "skill" && action === "get") {
    return readNearestSkillText(readStringFlag(flags, "cwd") ?? process.cwd());
  }
  if (resource === "skill" && action === "install") {
    const scopeFlag = readStringFlag(flags, "scope");
    const scope = scopeFlag === undefined ? "user" : scopeFlag === "user" || scopeFlag === "project" ? scopeFlag : undefined;
    if (!scope) {
      throw new Error("Flag --scope must be either 'user' or 'project'");
    }
    return installClaudeSkill({
      scope,
      cwd: readStringFlag(flags, "cwd"),
      source_path: readStringFlag(flags, "source"),
      force: flags.force === true,
    });
  }
  if (resource === "thread" && action === "run") {
    const sdk = await createSdk(flags);
    return sdk.threads.open(readStringFlag(flags, "thread-id", true) as string).run(
      readStringFlag(flags, "text", true) as string,
      {
        message_id: readStringFlag(flags, "message-id"),
        attachments: readJsonFlag(flags, "attachments") as unknown[] | undefined,
        provider: readStringFlag(flags, "provider"),
        model: readStringFlag(flags, "model"),
        model_options: readJsonFlag(flags, "model-options") as Record<string, unknown> | undefined,
        provider_options: readJsonFlag(flags, "provider-options") as Record<string, unknown> | undefined,
        assistant_delivery_mode: readStringFlag(flags, "assistant-delivery-mode"),
        timeout: readStringFlag(flags, "timeout") ? Number(readStringFlag(flags, "timeout")) : undefined,
      },
    );
  }

  throw new Error(
    "Unknown command. Supported commands: `project list|get|create|delete`, `thread list|get|create|delete|run`, `message send`, `skill get|install`.",
  );
}

if (import.meta.main) {
  runCli(process.argv.slice(2))
    .then((result) => {
      const output = formatCliResult(result);
      if (output !== undefined) {
        process.stdout.write(output);
      }
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
