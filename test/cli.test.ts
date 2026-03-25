import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import { formatCliResult, runCli } from "../src/cli.ts";

const tempRoots: string[] = [];
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const hasBun = spawnSync("bun", ["--version"], { encoding: "utf8" }).status === 0;
const bunIt = hasBun ? it : it.skip;

const SCHEMA_SQL = `
  CREATE TABLE orchestration_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    aggregate_kind TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    stream_version INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    command_id TEXT,
    causation_event_id TEXT,
    correlation_id TEXT,
    actor_kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL
  );
  CREATE UNIQUE INDEX idx_orch_events_stream_version
  ON orchestration_events(aggregate_kind, stream_id, stream_version);
  CREATE TABLE orchestration_command_receipts (
    command_id TEXT PRIMARY KEY,
    aggregate_kind TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    accepted_at TEXT NOT NULL,
    result_sequence INTEGER NOT NULL,
    status TEXT NOT NULL,
    error TEXT
  );
  CREATE TABLE projection_projects (
    project_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    workspace_root TEXT NOT NULL,
    default_model TEXT,
    scripts_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE TABLE projection_threads (
    thread_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    branch TEXT,
    worktree_path TEXT,
    latest_turn_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    runtime_mode TEXT NOT NULL DEFAULT 'full-access',
    interaction_mode TEXT NOT NULL DEFAULT 'default'
  );
  CREATE TABLE projection_thread_messages (
    message_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    turn_id TEXT,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    is_streaming INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    attachments_json TEXT
  );
  CREATE TABLE projection_thread_activities (
    activity_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    turn_id TEXT,
    tone TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sequence INTEGER
  );
  CREATE TABLE projection_thread_sessions (
    thread_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    provider_name TEXT,
    provider_session_id TEXT,
    provider_thread_id TEXT,
    active_turn_id TEXT,
    last_error TEXT,
    updated_at TEXT NOT NULL,
    runtime_mode TEXT NOT NULL DEFAULT 'full-access'
  );
  CREATE TABLE projection_turns (
    row_id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    turn_id TEXT,
    pending_message_id TEXT,
    assistant_message_id TEXT,
    state TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    checkpoint_turn_count INTEGER,
    checkpoint_ref TEXT,
    checkpoint_status TEXT,
    checkpoint_files_json TEXT NOT NULL,
    source_proposed_plan_thread_id TEXT,
    source_proposed_plan_id TEXT,
    UNIQUE (thread_id, turn_id),
    UNIQUE (thread_id, checkpoint_turn_count)
  );
  CREATE TABLE projection_pending_approvals (
    request_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    turn_id TEXT,
    status TEXT NOT NULL,
    decision TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE TABLE projection_state (
    projector TEXT PRIMARY KEY,
    last_applied_sequence INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE projection_thread_proposed_plans (
    plan_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    turn_id TEXT,
    plan_markdown TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    implemented_at TEXT,
    implementation_thread_id TEXT
  );
  CREATE TABLE provider_session_runtime (
    runtime_session_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    runtime_mode TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

class FakeWsServer {
  readonly commands: Array<Record<string, unknown>> = [];
  readonly portPromise: Promise<number>;
  private readonly server = new WebSocketServer({ port: 0, host: "127.0.0.1" });

  constructor(
    private readonly response: Record<string, unknown> = { result: { sequence: 42 } },
    private readonly onCommand?: (command: Record<string, unknown>) => void,
  ) {
    this.portPromise = new Promise((resolvePort) => {
      this.server.on("listening", () => {
        const address = this.server.address();
        if (!address || typeof address === "string") {
          throw new Error("failed to bind websocket test server");
        }
        resolvePort(address.port);
      });
    });
    this.server.on("connection", (socket: WebSocket) => {
      socket.on("message", (data: Buffer) => {
        const message = JSON.parse(data.toString("utf8")) as { id: string; body: { command: Record<string, unknown> } };
        this.commands.push(message.body.command);
        this.onCommand?.(message.body.command);
        socket.send(JSON.stringify({ id: message.id, ...this.response }));
      });
    });
  }

  async close(): Promise<void> {
    await new Promise<void>((resolveClose, rejectClose) => {
      this.server.close((error?: Error) => {
        if (error) {
          rejectClose(error);
          return;
        }
        resolveClose();
      });
    });
  }
}

function makeSkillTree(): { root: string; nested: string; contents: string } {
  const root = join(tmpdir(), `t3-code-cli-cli-${Math.random().toString(36).slice(2)}`);
  const nested = join(root, "workspace", "nested");
  const contents = "# CLI Skill\n\nRead me via the command.\n";
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, "SKILL.md"), contents, "utf8");
  tempRoots.push(root);
  return { root, nested, contents };
}

function makeDb(): { root: string; workspace: string; db_path: string } {
  const root = join(tmpdir(), `t3-code-cli-cli-${Math.random().toString(36).slice(2)}`);
  const workspace = join(root, "workspace");
  const db_path = join(root, "state.sqlite");
  mkdirSync(workspace, { recursive: true });
  tempRoots.push(root);
  const db = new DatabaseSync(db_path);
  db.exec(SCHEMA_SQL);
  db.close();
  return { root, workspace, db_path };
}

function insertProject(db_path: string, input: { id: string; title: string; workspace_root: string }): void {
  const now = "2026-03-22T00:00:00.000Z";
  const db = new DatabaseSync(db_path);
  db.prepare(`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model, scripts_json, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, NULL, '[]', ?, ?, NULL)
  `).run(input.id, input.title, input.workspace_root, now, now);
  db.close();
}

function insertThread(db_path: string, input: { id: string; project_id: string; title: string }): void {
  const now = "2026-03-22T00:00:00.000Z";
  const db = new DatabaseSync(db_path);
  db.prepare(`
    INSERT INTO projection_threads (
      thread_id, project_id, title, model, branch, worktree_path, latest_turn_id,
      created_at, updated_at, deleted_at, runtime_mode, interaction_mode
    ) VALUES (?, ?, ?, 'gpt-5.4', NULL, NULL, NULL, ?, ?, NULL, 'full-access', 'default')
  `).run(input.id, input.project_id, input.title, now, now);
  db.close();
}

function markProjectDeleted(db_path: string, project_id: string, deleted_at: string): void {
  const db = new DatabaseSync(db_path);
  db.prepare(`
    UPDATE projection_projects SET deleted_at = ?, updated_at = ? WHERE project_id = ?
  `).run(deleted_at, deleted_at, project_id);
  db.close();
}

function markThreadDeleted(db_path: string, thread_id: string, deleted_at: string): void {
  const db = new DatabaseSync(db_path);
  db.prepare(`
    UPDATE projection_threads SET deleted_at = ?, updated_at = ? WHERE thread_id = ?
  `).run(deleted_at, deleted_at, thread_id);
  db.close();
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

  it("shows help for thread delete before validating required flags", async () => {
    await expect(runCli(["thread", "delete", "--help"])).resolves.toContain(
      "Usage: t3-code-cli thread delete --thread-id <id>",
    );
  });

  it("shows help for message send before validating required flags", async () => {
    await expect(runCli(["message", "send", "--help"])).resolves.toContain(
      "Usage: t3-code-cli message send --thread-id <id> --text <text>",
    );
  });
});

describe("delete CLI commands", () => {
  it("dispatches project delete through the SDK", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "project.delete") {
        markProjectDeleted(db_path, String(command.projectId), String(command.deletedAt));
      }
    });
    const port = await server.portPromise;

    await expect(
      runCli(["project", "delete", "--project-id", "project-1", "--db", db_path, "--server-url", `ws://127.0.0.1:${port}`, "--timeout", "50"]),
    ).resolves.toBeUndefined();

    expect(server.commands[0]?.type).toBe("project.delete");
    await server.close();
  });

  it("dispatches thread delete through the SDK", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    insertThread(db_path, { id: "thread-1", project_id: "project-1", title: "Agent thread" });
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "thread.delete") {
        markThreadDeleted(db_path, String(command.threadId), String(command.deletedAt));
      }
    });
    const port = await server.portPromise;

    await expect(
      runCli(["thread", "delete", "--thread-id", "thread-1", "--db", db_path, "--server-url", `ws://127.0.0.1:${port}`, "--timeout", "50"]),
    ).resolves.toBeUndefined();

    expect(server.commands[0]?.type).toBe("thread.delete");
    await server.close();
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
