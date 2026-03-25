import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import { findDefaultServerUrl, T3Code } from "../src/sdk.ts";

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

const tempRoots: string[] = [];

function makeDb(): { root: string; workspace: string; db_path: string } {
  const root = join(tmpdir(), `t3-code-cli-test-${Math.random().toString(36).slice(2)}`);
  const workspace = join(root, "workspace");
  const db_path = join(root, "state.sqlite");
  mkdirSync(workspace, { recursive: true });
  tempRoots.push(root);
  const db = new DatabaseSync(db_path);
  db.exec(SCHEMA_SQL);
  db.close();
  return { root, workspace, db_path };
}

function insertProject(db_path: string, input: { id: string; title: string; workspace_root: string; default_model?: string }): void {
  const now = "2026-03-22T00:00:00.000Z";
  const db = new DatabaseSync(db_path);
  db.prepare(`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model, scripts_json, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, '[]', ?, ?, NULL)
  `).run(input.id, input.title, input.workspace_root, input.default_model ?? null, now, now);
  db.close();
}

function insertThread(
  db_path: string,
  input: { id: string; project_id: string; title: string; model?: string; runtime_mode?: string; interaction_mode?: string },
): void {
  const now = "2026-03-22T00:00:00.000Z";
  const db = new DatabaseSync(db_path);
  db.prepare(`
    INSERT INTO projection_threads (
      thread_id, project_id, title, model, branch, worktree_path, latest_turn_id,
      created_at, updated_at, deleted_at, runtime_mode, interaction_mode
    ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL, ?, ?)
  `).run(
    input.id,
    input.project_id,
    input.title,
    input.model ?? "gpt-5.4",
    now,
    now,
    input.runtime_mode ?? "full-access",
    input.interaction_mode ?? "default",
  );
  db.close();
}

function insertMessage(db_path: string, input: { id: string; thread_id: string; role: string; text: string; turn_id?: string }): void {
  const now = "2026-03-22T00:00:00.000Z";
  const db = new DatabaseSync(db_path);
  db.prepare(`
    INSERT INTO projection_thread_messages (
      message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at, attachments_json
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)
  `).run(input.id, input.thread_id, input.turn_id ?? null, input.role, input.text, now, now);
  db.close();
}

function markProjectDeleted(db_path: string, project_id: string, deleted_at = "2026-03-22T01:00:00.000Z"): void {
  const db = new DatabaseSync(db_path);
  db.prepare(`
    UPDATE projection_projects SET deleted_at = ?, updated_at = ? WHERE project_id = ?
  `).run(deleted_at, deleted_at, project_id);
  db.close();
}

function markThreadDeleted(db_path: string, thread_id: string, deleted_at = "2026-03-22T01:00:00.000Z"): void {
  const db = new DatabaseSync(db_path);
  db.prepare(`
    UPDATE projection_threads SET deleted_at = ?, updated_at = ? WHERE thread_id = ?
  `).run(deleted_at, deleted_at, thread_id);
  db.close();
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("T3Code TypeScript SDK", () => {
  it("throws when the database does not exist", () => {
    const root = join(tmpdir(), `t3-code-cli-test-${Math.random().toString(36).slice(2)}`);
    const db_path = join(root, "state.sqlite");
    tempRoots.push(root);

    expect(() => new T3Code(db_path)).toThrow(/Database does not exist/);
  });

  it("reads existing projects, threads, and messages from the T3 database", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    insertThread(db_path, { id: "thread-1", project_id: "project-1", title: "Agent thread" });
    insertMessage(db_path, { id: "message-1", thread_id: "thread-1", role: "user", text: "Build a changelog" });
    insertMessage(db_path, { id: "message-2", thread_id: "thread-1", role: "assistant", text: "Created the changelog draft.", turn_id: "turn-1" });

    const sdk = new T3Code(db_path, { discover_server: false });
    const project = await sdk.projects.get("project-1");
    const byWorkspace = await sdk.projects.get_by_workspace_root(workspace);
    const reused = await sdk.projects.get_or_create({ workspace_root: workspace });
    const thread = await sdk.threads.get("thread-1");

    expect(project?.id).toBe("project-1");
    expect(byWorkspace?.id).toBe("project-1");
    expect(reused.id).toBe("project-1");
    expect(thread?.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(() => JSON.stringify(project)).not.toThrow();
    expect(() => JSON.stringify(thread)).not.toThrow();
  });

  it("searches and writes project files without mutating SQLite", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });

    const sdk = new T3Code(db_path, { discover_server: false });
    const initial = await sdk.projects.open("project-1").files.search_entries("main.py");
    const writeResult = await sdk.projects.open("project-1").files.write_file("src/main.py", "print('hello')\n");
    const afterWrite = await sdk.projects.open("project-1").files.search_entries("main.py");

    expect(initial.entries).toEqual([]);
    expect(writeResult.relative_path).toBe("src/main.py");
    expect(afterWrite.entries[0]?.path).toBe("src/main.py");
  });

  it("rejects invalid inputs and local write attempts", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    insertThread(db_path, { id: "thread-1", project_id: "project-1", title: "Validation" });

    const sdk = new T3Code(db_path, { discover_server: false });

    await expect(sdk.projects.open("project-1").files.write_file("../outside.py", "bad")).rejects.toThrow(
      /relative_path must stay inside the project workspace/,
    );
    await expect(sdk.threads.open("thread-1").messages.send("")).rejects.toThrow(/text must be a non-empty string/);
    await expect(sdk.threads.open("thread-1").set_runtime_mode("unsafe-mode")).rejects.toThrow(/runtime_mode must be one of/);
    await expect(sdk.threads.open("thread-1").approvals.respond("approval-1", "yes")).rejects.toThrow(/decision must be one of/);
    await expect(sdk.projects.create({ workspace_root: workspace })).rejects.toThrow(/requires a configured T3 websocket server/);
    await expect(sdk.projects.update("project-1", { title: "Renamed" })).rejects.toThrow(/read-only mode/);
    await expect(sdk.threads.open("thread-1").messages.record_assistant({ turn_id: "turn-1", text: "Done" })).rejects.toThrow(
      /read-only mode/,
    );
  });

  it("dispatches project.create to the websocket server", async () => {
    const { db_path, workspace } = makeDb();
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "project.create") {
        insertProject(db_path, {
          id: String(command.projectId),
          title: String(command.title),
          workspace_root: String(command.workspaceRoot),
          default_model: typeof command.defaultModel === "string" ? String(command.defaultModel) : undefined,
        });
      }
    });
    const port = await server.portPromise;
    const sdk = new T3Code(db_path, { server_url: `ws://127.0.0.1:${port}` });

    const project = await sdk.projects.create({
      workspace_root: workspace,
      title: "Live Project",
      create_initial_thread: false,
      timeout: 50,
    });

    expect(project.title).toBe("Live Project");
    expect(server.commands[0]?.type).toBe("project.create");
    await server.close();
  });

  it("discovers the default local server url from the desktop log", () => {
    const root = join(tmpdir(), `t3-code-cli-log-${Math.random().toString(36).slice(2)}`);
    const log_path = join(root, "desktop-main.log");
    tempRoots.push(root);
    mkdirSync(root, { recursive: true });
    writeFileSync(
      log_path,
      [
        "[2026-03-22T06:53:40.108Z] [desktop run=1] bootstrap resolved websocket url=ws://127.0.0.1:1111/?token=old",
        "[2026-03-22T06:54:40.108Z] [desktop run=2] bootstrap resolved websocket url=ws://127.0.0.1:2222/?token=new",
      ].join("\n"),
      "utf8",
    );

    expect(findDefaultServerUrl(log_path)).toBe("ws://127.0.0.1:2222/?token=new");
  });

  it("uses the discovered local server url when no explicit server_url is provided", async () => {
    const { db_path, workspace } = makeDb();
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "project.create") {
        insertProject(db_path, {
          id: String(command.projectId),
          title: String(command.title),
          workspace_root: String(command.workspaceRoot),
          default_model: typeof command.defaultModel === "string" ? String(command.defaultModel) : undefined,
        });
      }
    });
    const port = await server.portPromise;
    vi.stubEnv("T3_CODE_SERVER_URL", `ws://127.0.0.1:${port}`);

    try {
      const sdk = new T3Code(db_path);
      const project = await sdk.projects.create({
        workspace_root: workspace,
        title: "Discovered Server Project",
        create_initial_thread: false,
        timeout: 50,
      });

      expect(project.title).toBe("Discovered Server Project");
      expect(server.commands[0]?.type).toBe("project.create");
    } finally {
      vi.unstubAllEnvs();
      await server.close();
    }
  });

  it("dispatches thread.create and thread.turn.start to the websocket server", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "thread.create") {
        insertThread(db_path, {
          id: String(command.threadId),
          project_id: String(command.projectId),
          title: String(command.title),
          model: String(command.model),
          runtime_mode: String(command.runtimeMode),
          interaction_mode: String(command.interactionMode),
        });
      }
      if (command.type === "thread.turn.start") {
        const message = command.message as Record<string, unknown>;
        insertMessage(db_path, {
          id: String(message.messageId),
          thread_id: String(command.threadId),
          role: "user",
          text: String(message.text),
        });
      }
    });
    const port = await server.portPromise;
    const sdk = new T3Code(db_path, { server_url: `ws://127.0.0.1:${port}` });

    const thread = await sdk.projects.open("project-1").threads.create({ title: "Live Thread", timeout: 50 });
    const message = await sdk.threads.open(thread.id).messages.send("Execute the task", {
      provider: "codex",
      model: "gpt-5.4",
      assistant_delivery_mode: "buffered",
    });

    expect(thread.title).toBe("Live Thread");
    expect(message.text).toBe("Execute the task");
    expect(server.commands[0]?.type).toBe("thread.create");
    expect(server.commands[1]?.type).toBe("thread.turn.start");
    await server.close();
  });

  it("dispatches project.delete to the websocket server", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "project.delete") {
        markProjectDeleted(db_path, String(command.projectId), String(command.deletedAt));
      }
    });
    const port = await server.portPromise;
    const sdk = new T3Code(db_path, { server_url: `ws://127.0.0.1:${port}` });

    await expect(sdk.projects.delete("project-1", { timeout: 50 })).resolves.toBeUndefined();

    expect(server.commands[0]?.type).toBe("project.delete");
    expect((await sdk.projects.get("project-1"))).toBeUndefined();
    expect((await sdk.projects.get("project-1", { include_deleted: true }))?.deleted_at).toBeDefined();
    await server.close();
  });

  it("dispatches thread.delete to the websocket server", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    insertThread(db_path, { id: "thread-1", project_id: "project-1", title: "Agent thread" });
    const server = new FakeWsServer({ result: { sequence: 42 } }, (command) => {
      if (command.type === "thread.delete") {
        markThreadDeleted(db_path, String(command.threadId), String(command.deletedAt));
      }
    });
    const port = await server.portPromise;
    const sdk = new T3Code(db_path, { server_url: `ws://127.0.0.1:${port}` });

    await expect(sdk.threads.open("thread-1").delete({ timeout: 50 })).resolves.toBeUndefined();

    expect(server.commands[0]?.type).toBe("thread.delete");
    expect((await sdk.threads.get("thread-1"))).toBeUndefined();
    expect((await sdk.threads.get("thread-1", { include_deleted: true }))?.deleted_at).toBeDefined();
    await server.close();
  });

  it("surfaces server-side project mismatch during thread creation", async () => {
    const { db_path, workspace } = makeDb();
    insertProject(db_path, { id: "project-1", title: "Primary Project", workspace_root: workspace });
    const server = new FakeWsServer({
      error: {
        message: "Error: Orchestration command invariant failed (thread.create): Project 'project-1' does not exist for command 'thread.create'.",
      },
    });
    const port = await server.portPromise;
    const sdk = new T3Code(db_path, { server_url: `ws://127.0.0.1:${port}` });

    await expect(sdk.projects.open("project-1").threads.create({ title: "Live Thread", timeout: 50 })).rejects.toThrow(
      /not on the server/,
    );
    await server.close();
  });

  it("enables prefer_server by default when server_url is set", () => {
    const { db_path } = makeDb();
    const sdk = new T3Code(db_path, { server_url: "ws://127.0.0.1:9999" });

    expect(sdk.prefer_server).toBe(true);
  });

  it("enables prefer_server by default when a local server url is discovered", () => {
    const { db_path } = makeDb();
    vi.stubEnv("T3_CODE_SERVER_URL", "ws://127.0.0.1:9999");

    try {
      const sdk = new T3Code(db_path);
      expect(sdk.prefer_server).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
