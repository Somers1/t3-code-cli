import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export const DEFAULT_DB_PATH = join(homedir(), ".t3", "userdata", "state.sqlite");
export const DEFAULT_MODEL = "gpt-5.4";
export const DEFAULT_RUNTIME_MODE = "full-access";
export const DEFAULT_INTERACTION_MODE = "default";
export const DEFAULT_PROVIDER = "codex";
export const DEFAULT_ASSISTANT_DELIVERY_MODE = "buffered";
export const DEFAULT_SERVER_LOG_PATH = join(homedir(), ".t3", "userdata", "logs", "desktop-main.log");

const MAX_SEARCH_LIMIT = 200;
const MAX_QUERY_LENGTH = 256;
const MAX_PATH_LENGTH = 512;
const MAX_INPUT_CHARS = 120_000;
const MAX_ATTACHMENTS = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const RUNTIME_MODES = new Set(["approval-required", "full-access"]);
const INTERACTION_MODES = new Set(["default", "plan"]);
const PROVIDERS = new Set(["codex", "claudeAgent"]);
const ASSISTANT_DELIVERY_MODES = new Set(["buffered", "streaming"]);
const APPROVAL_DECISIONS = new Set(["accept", "acceptForSession", "decline", "cancel"]);
const SESSION_STATUSES = new Set(["idle", "starting", "running", "ready", "interrupted", "stopped", "error"]);
const ACTIVITY_TONES = new Set(["info", "tool", "approval", "error"]);
const PROJECT_SCRIPT_ICONS = new Set(["play", "test", "lint", "configure", "build", "debug"]);
const REQUIRED_TABLES = [
  "orchestration_events",
  "orchestration_command_receipts",
  "projection_projects",
  "projection_threads",
  "projection_thread_messages",
  "projection_thread_activities",
  "projection_thread_sessions",
  "projection_turns",
  "projection_pending_approvals",
  "projection_state",
  "projection_thread_proposed_plans",
  "provider_session_runtime",
] as const;
type JsonMap = Record<string, unknown>;
type Row = Record<string, unknown>;

function utcNow(): string {
  return new Date().toISOString();
}

function newId(): string {
  return randomUUID();
}

function trimmed(value: unknown, name: string, options: { allowEmpty?: boolean; maxLength?: number } = {}): string {
  if (typeof value !== "string") {
    throw new TypeError(`${name} must be a string`);
  }
  const normalized = value.trim();
  if (!options.allowEmpty && normalized.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  if (options.maxLength !== undefined && normalized.length > options.maxLength) {
    throw new Error(`${name} must be at most ${options.maxLength} characters`);
  }
  return normalized;
}

function optionalTrimmed(value: unknown, name: string, maxLength?: number): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return maxLength === undefined ? trimmed(value, name) : trimmed(value, name, { maxLength });
}

function validateEnum<T extends string>(value: unknown, name: string, allowed: Set<T>): T {
  const normalized = trimmed(value, name) as T;
  if (!allowed.has(normalized)) {
    throw new Error(`${name} must be one of: ${[...allowed].sort().join(", ")}`);
  }
  return normalized;
}

function validateJsonMapping(value: unknown, name: string): JsonMap | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be a dictionary`);
  }
  return value as JsonMap;
}

function jsonLoads<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) {
    return fallback;
  }
  return JSON.parse(value) as T;
}

function coercePath(value: string): string {
  return resolve(value.replace(/^~(?=$|\/)/, homedir()));
}

function relativePath(root: string, input: string): string {
  const normalized = trimmed(input, "relative_path", { maxLength: MAX_PATH_LENGTH });
  const candidate = resolve(root, normalized);
  if (!candidate.startsWith(`${root}/`) && candidate !== root) {
    throw new Error("relative_path must stay inside the project workspace");
  }
  return candidate;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export function findDefaultServerUrl(log_path = DEFAULT_SERVER_LOG_PATH): string | undefined {
  if (!existsSync(log_path)) {
    return undefined;
  }
  const contents = readFileSync(log_path, "utf8");
  const matches = [...contents.matchAll(/bootstrap resolved websocket url=(ws:\/\/[^\s]+|wss:\/\/[^\s]+)/g)];
  const last = matches.at(-1)?.[1];
  return typeof last === "string" ? last : undefined;
}

export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  icon: string;
  run_on_worktree_create: boolean;
}

export interface ProjectEntry {
  path: string;
  kind: string;
  parent_path: string | undefined;
}

export interface ProjectSearchResult {
  entries: ProjectEntry[];
  truncated: boolean;
}

export interface FileWriteResult {
  relative_path: string;
}

export interface ImageAttachment {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  type: string;
}

export interface Message {
  id: string;
  thread_id: string;
  turn_id: string | undefined;
  role: string;
  text: string;
  attachments: ImageAttachment[];
  streaming: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProposedPlan {
  id: string;
  thread_id: string;
  turn_id: string | undefined;
  plan_markdown: string;
  implemented_at: string | undefined;
  implementation_thread_id: string | undefined;
  created_at: string;
  updated_at: string;
}

export interface ThreadActivity {
  id: string;
  thread_id: string;
  tone: string;
  kind: string;
  summary: string;
  payload: JsonMap;
  turn_id: string | undefined;
  sequence: number | undefined;
  created_at: string;
}

export interface Session {
  thread_id: string;
  status: string;
  provider_name: string | undefined;
  runtime_mode: string;
  active_turn_id: string | undefined;
  last_error: string | undefined;
  updated_at: string;
}

export interface CheckpointFile {
  path: string;
  kind: string;
  additions: number;
  deletions: number;
}

export interface CheckpointSummary {
  turn_id: string;
  checkpoint_turn_count: number;
  checkpoint_ref: string;
  status: string;
  files: CheckpointFile[];
  assistant_message_id: string | undefined;
  completed_at: string;
}

export interface LatestTurn {
  turn_id: string;
  state: string;
  requested_at: string;
  started_at: string | undefined;
  completed_at: string | undefined;
  assistant_message_id: string | undefined;
  source_proposed_plan_thread_id: string | undefined;
  source_proposed_plan_id: string | undefined;
}

export interface PendingApproval {
  request_id: string;
  thread_id: string;
  turn_id: string | undefined;
  status: string;
  decision: string | undefined;
  created_at: string;
  resolved_at: string | undefined;
}

export interface Turn {
  thread_id: string;
  turn_id: string | undefined;
  pending_message_id: string | undefined;
  source_proposed_plan_thread_id: string | undefined;
  source_proposed_plan_id: string | undefined;
  assistant_message_id: string | undefined;
  state: string;
  requested_at: string;
  started_at: string | undefined;
  completed_at: string | undefined;
  checkpoint_turn_count: number | undefined;
  checkpoint_ref: string | undefined;
  checkpoint_status: string | undefined;
  checkpoint_files: CheckpointFile[];
}

export interface DispatchReceipt {
  command_id: string;
  sequence: number;
}

interface AttachmentInput {
  type?: string;
  id?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  dataUrl?: string;
}

function validateAttachments(attachments?: unknown): Array<Record<string, unknown>> {
  if (attachments === undefined || attachments === null) {
    return [];
  }
  if (!Array.isArray(attachments)) {
    throw new TypeError("attachments must be an iterable of dictionaries");
  }
  const normalized = attachments.map((attachment, index) => {
    if (typeof attachment !== "object" || attachment === null || Array.isArray(attachment)) {
      throw new TypeError(`attachments[${index}] must be a dictionary`);
    }
    const input = attachment as AttachmentInput;
    const attachmentType = validateEnum(input.type ?? "image", "attachment.type", new Set(["image"]));
    const name = trimmed(input.name ?? "", "attachment.name", { maxLength: 255 });
    const mimeType = trimmed(input.mimeType ?? "", "attachment.mimeType", { maxLength: 100 });
    if (!mimeType.toLowerCase().startsWith("image/")) {
      throw new Error("attachment.mimeType must start with 'image/'");
    }
    if (!Number.isInteger(input.sizeBytes) || (input.sizeBytes ?? -1) < 0 || (input.sizeBytes ?? 0) > MAX_IMAGE_BYTES) {
      throw new Error(`attachment.sizeBytes must be an integer between 0 and ${MAX_IMAGE_BYTES}`);
    }
    return {
      type: attachmentType,
      id: trimmed(input.id ?? newId(), "attachment.id", { maxLength: 128 }),
      name,
      mimeType,
      sizeBytes: input.sizeBytes,
    };
  });
  if (normalized.length > MAX_ATTACHMENTS) {
    throw new Error(`attachments cannot contain more than ${MAX_ATTACHMENTS} items`);
  }
  return normalized;
}

function validateLiveAttachments(attachments?: unknown): Array<Record<string, unknown>> {
  if (attachments === undefined || attachments === null) {
    return [];
  }
  if (!Array.isArray(attachments)) {
    throw new TypeError("attachments must be an iterable of dictionaries");
  }
  const normalized = attachments.map((attachment, index) => {
    if (typeof attachment !== "object" || attachment === null || Array.isArray(attachment)) {
      throw new TypeError(`attachments[${index}] must be a dictionary`);
    }
    const input = attachment as AttachmentInput;
    const type = validateEnum(input.type ?? "image", "attachment.type", new Set(["image"]));
    const name = trimmed(input.name ?? "", "attachment.name", { maxLength: 255 });
    const mimeType = trimmed(input.mimeType ?? "", "attachment.mimeType", { maxLength: 100 });
    const dataUrl = trimmed(input.dataUrl ?? "", "attachment.dataUrl");
    if (!Number.isInteger(input.sizeBytes) || (input.sizeBytes ?? -1) < 0 || (input.sizeBytes ?? 0) > MAX_IMAGE_BYTES) {
      throw new Error(`attachment.sizeBytes must be an integer between 0 and ${MAX_IMAGE_BYTES}`);
    }
    return {
      type,
      name,
      mimeType,
      sizeBytes: input.sizeBytes,
      dataUrl,
    };
  });
  if (normalized.length > MAX_ATTACHMENTS) {
    throw new Error(`attachments cannot contain more than ${MAX_ATTACHMENTS} items`);
  }
  return normalized;
}

function validateScripts(scripts?: unknown): Array<Record<string, unknown>> {
  if (scripts === undefined || scripts === null) {
    return [];
  }
  if (!Array.isArray(scripts)) {
    throw new TypeError("scripts must be an iterable of dictionaries");
  }
  return scripts.map((script, index) => {
    if (typeof script !== "object" || script === null || Array.isArray(script)) {
      throw new TypeError(`scripts[${index}] must be a dictionary`);
    }
    const item = script as Record<string, unknown>;
    const runOnWorktreeCreate = item.runOnWorktreeCreate;
    if (typeof runOnWorktreeCreate !== "boolean") {
      throw new TypeError("script.runOnWorktreeCreate must be a boolean");
    }
    return {
      id: trimmed(item.id ?? "", "script.id"),
      name: trimmed(item.name ?? "", "script.name"),
      command: trimmed(item.command ?? "", "script.command"),
      icon: validateEnum(item.icon ?? "", "script.icon", PROJECT_SCRIPT_ICONS),
      runOnWorktreeCreate,
    };
  });
}

function checkpointFilesFromJson(value: unknown): CheckpointFile[] {
  return jsonLoads<Array<Record<string, unknown>>>(value, []).map((item) => ({
    path: String(item.path ?? ""),
    kind: String(item.kind ?? ""),
    additions: Number(item.additions ?? 0),
    deletions: Number(item.deletions ?? 0),
  }));
}

function imageAttachmentsFromJson(value: unknown): ImageAttachment[] {
  return jsonLoads<Array<Record<string, unknown>>>(value, []).map((item) => ({
    id: String(item.id ?? ""),
    name: String(item.name ?? ""),
    mime_type: String(item.mimeType ?? ""),
    size_bytes: Number(item.sizeBytes ?? 0),
    type: String(item.type ?? "image"),
  }));
}

export class ProjectModel {
  constructor(
    public id: string,
    public title: string,
    public workspace_root: string,
    public default_model: string | undefined,
    public scripts: ProjectScript[],
    public created_at: string,
    public updated_at: string,
    public deleted_at: string | undefined,
    private readonly _sdk: T3Code,
  ) {}

  async refresh(): Promise<ProjectModel> {
    return this._sdk._require_project(this.id);
  }

  async update(options: {
    title?: string;
    workspace_root?: string;
    default_model?: string;
    scripts?: unknown[];
  }): Promise<ProjectModel> {
    return this._sdk.projects.update(this.id, options);
  }

  async delete(): Promise<void> {
    return this._sdk.projects.delete(this.id);
  }

  async create_thread(options: {
    title?: string;
    model?: string;
    runtime_mode?: string;
    interaction_mode?: string;
    branch?: string | undefined;
    worktree_path?: string | undefined;
    live?: boolean | undefined;
    timeout?: number | undefined;
  } = {}): Promise<ThreadModel> {
    return this._sdk.projects.open(this.id).threads.create(options);
  }

  async get_threads(options: { include_deleted?: boolean } = {}): Promise<ThreadModel[]> {
    return this._sdk.projects.open(this.id).threads.list(options);
  }

  async get_thread(thread_id: string, options: { include_deleted?: boolean } = {}): Promise<ThreadModel | undefined> {
    return this._sdk.projects.open(this.id).threads.get(thread_id, options);
  }

  async find_thread(title: string, options: { include_deleted?: boolean } = {}): Promise<ThreadModel | undefined> {
    const normalized = trimmed(title, "title");
    const threads = await this.get_threads(options);
    return threads.find((thread) => thread.title === normalized);
  }

  async get_or_create_thread(options: { title: string; model?: string }): Promise<ThreadModel> {
    return this._sdk.projects.open(this.id).threads.get_or_create(options);
  }

  async search_entries(query: string, options: { limit?: number } = {}): Promise<ProjectSearchResult> {
    return this._sdk.projects.open(this.id).files.search_entries(query, options);
  }

  async write_file(relative_path: string, contents: string): Promise<FileWriteResult> {
    return this._sdk.projects.open(this.id).files.write_file(relative_path, contents);
  }

  toJSON(): Record<string, unknown> {
    return {
      id: this.id,
      title: this.title,
      workspace_root: this.workspace_root,
      default_model: this.default_model,
      scripts: this.scripts,
      created_at: this.created_at,
      updated_at: this.updated_at,
      deleted_at: this.deleted_at,
    };
  }
}

export class ThreadModel {
  constructor(
    public id: string,
    public project_id: string,
    public title: string,
    public model: string,
    public runtime_mode: string,
    public interaction_mode: string,
    public branch: string | undefined,
    public worktree_path: string | undefined,
    public latest_turn: LatestTurn | undefined,
    public messages: Message[],
    public proposed_plans: ProposedPlan[],
    public activities: ThreadActivity[],
    public checkpoints: CheckpointSummary[],
    public turns: Turn[],
    public pending_approvals: PendingApproval[],
    public session: Session | undefined,
    public created_at: string,
    public updated_at: string,
    public deleted_at: string | undefined,
    private readonly _sdk: T3Code,
  ) {}

  async refresh(): Promise<ThreadModel> {
    return this._sdk._require_thread(this.id);
  }

  async update(options: { title?: string; model?: string; branch?: string; worktree_path?: string }): Promise<ThreadModel> {
    return this._sdk.threads.open(this.id).update(options);
  }

  async delete(): Promise<void> {
    return this._sdk.threads.open(this.id).delete();
  }

  async send_message(
    text: string,
    options: {
      run?: boolean;
      message_id?: string;
      attachments?: unknown[];
      provider?: string;
      model?: string;
      model_options?: JsonMap;
      provider_options?: JsonMap;
      assistant_delivery_mode?: string;
      source_proposed_plan_thread_id?: string;
      source_proposed_plan_id?: string;
    } = {},
  ): Promise<Message> {
    return this._sdk.threads.open(this.id).messages.send(text, options);
  }

  async get_messages(options: { limit?: number } = {}): Promise<Message[]> {
    return this._sdk.threads.open(this.id).messages.list(options);
  }

  async record_assistant_message(options: {
    turn_id: string;
    text: string;
    message_id?: string;
    attachments?: unknown[];
    streaming?: boolean;
  }): Promise<Message> {
    return this._sdk.threads.open(this.id).messages.record_assistant(options);
  }

  async get_activities(options: { limit?: number } = {}): Promise<ThreadActivity[]> {
    return this._sdk.threads.open(this.id).activities.list(options);
  }

  async append_activity(options: {
    kind: string;
    summary: string;
    payload?: JsonMap;
    tone?: string;
    turn_id?: string;
    sequence?: number;
    activity_id?: string;
  }): Promise<ThreadActivity> {
    return this._sdk.threads.open(this.id).activities.append(options);
  }

  async get_session(): Promise<Session | undefined> {
    return this._sdk.threads.open(this.id).session.get();
  }

  async set_session(options: {
    status: string;
    provider_name?: string;
    runtime_mode?: string;
    active_turn_id?: string;
    last_error?: string;
  }): Promise<Session> {
    return this._sdk.threads.open(this.id).session.set(options);
  }

  async stop_session(): Promise<void> {
    return this._sdk.threads.open(this.id).session.stop();
  }

  async get_proposed_plans(): Promise<ProposedPlan[]> {
    return this._sdk.threads.open(this.id).proposed_plans.list();
  }

  async upsert_proposed_plan(
    plan_markdown: string,
    options: { plan_id?: string; turn_id?: string; implemented_at?: string; implementation_thread_id?: string } = {},
  ): Promise<ProposedPlan> {
    return this._sdk.threads.open(this.id).proposed_plans.upsert(plan_markdown, options);
  }

  async get_pending_approvals(options: { active_only?: boolean } = {}): Promise<PendingApproval[]> {
    return this._sdk.threads.open(this.id).approvals.list(options);
  }

  async respond_to_approval(request_id: string, decision: string): Promise<PendingApproval> {
    return this._sdk.threads.open(this.id).approvals.respond(request_id, decision);
  }

  async respond_to_user_input(request_id: string, answers: JsonMap): Promise<void> {
    return this._sdk.threads.open(this.id).approvals.respond_to_user_input(request_id, answers);
  }

  async get_turns(): Promise<Turn[]> {
    return this._sdk.threads.open(this.id).turns.list();
  }

  async interrupt_turn(turn_id?: string): Promise<Turn> {
    return this._sdk.threads.open(this.id).turns.interrupt({ turn_id });
  }

  async complete_diff(options: {
    turn_id: string;
    checkpoint_turn_count: number;
    checkpoint_ref: string;
    status: string;
    files?: Array<Record<string, unknown>>;
    assistant_message_id?: string;
    completed_at?: string;
  }): Promise<Turn> {
    return this._sdk.threads.open(this.id).turns.complete_diff(options);
  }

  async get_checkpoints(): Promise<CheckpointSummary[]> {
    return this._sdk.threads.open(this.id).checkpoints.list();
  }

  async revert_to_checkpoint(turn_count: number): Promise<ThreadModel> {
    return this._sdk.threads.open(this.id).checkpoints.revert(turn_count);
  }

  async set_runtime_mode(runtime_mode: string): Promise<ThreadModel> {
    return this._sdk.threads.open(this.id).set_runtime_mode(runtime_mode);
  }

  async set_interaction_mode(interaction_mode: string): Promise<ThreadModel> {
    return this._sdk.threads.open(this.id).set_interaction_mode(interaction_mode);
  }

  async run(
    text: string,
    options: {
      message_id?: string;
      attachments?: unknown[];
      provider?: string;
      model?: string;
      model_options?: JsonMap;
      provider_options?: JsonMap;
      assistant_delivery_mode?: string;
      source_proposed_plan_thread_id?: string;
      source_proposed_plan_id?: string;
      timeout?: number;
    } = {},
  ): Promise<Message> {
    return this._sdk.threads.open(this.id).run(text, options);
  }

  toJSON(): Record<string, unknown> {
    return {
      id: this.id,
      project_id: this.project_id,
      title: this.title,
      model: this.model,
      runtime_mode: this.runtime_mode,
      interaction_mode: this.interaction_mode,
      branch: this.branch,
      worktree_path: this.worktree_path,
      latest_turn: this.latest_turn,
      messages: this.messages,
      proposed_plans: this.proposed_plans,
      activities: this.activities,
      checkpoints: this.checkpoints,
      turns: this.turns,
      pending_approvals: this.pending_approvals,
      session: this.session,
      created_at: this.created_at,
      updated_at: this.updated_at,
      deleted_at: this.deleted_at,
    };
  }
}

export class T3ServerClient {
  constructor(
    private readonly server_url?: string,
    private readonly server_token?: string,
    private readonly timeout = 60_000,
  ) {}

  get enabled(): boolean {
    return this.server_url !== undefined;
  }

  require_enabled(): void {
    if (!this.enabled) {
      throw new Error("Live server dispatch is not configured. Pass server_url=... to T3Code(...) to enable agent execution.");
    }
  }

  async dispatch_command(command: JsonMap): Promise<DispatchReceipt> {
    this.require_enabled();
    const response = await this.request("orchestration.dispatchCommand", { command });
    if (typeof response !== "object" || response === null) {
      throw new Error("Invalid response from T3 server");
    }
    const sequence = (response as Record<string, unknown>).sequence;
    if (!Number.isInteger(sequence)) {
      throw new Error("Missing sequence in T3 server response");
    }
    return {
      command_id: String(command.commandId),
      sequence: Number(sequence),
    };
  }

  private build_url(): string {
    if (!this.server_url) {
      throw new Error("server_url is required");
    }
    const url = new URL(this.server_url);
    if (this.server_token && !url.searchParams.has("token")) {
      url.searchParams.set("token", this.server_token);
    }
    return url.toString();
  }

  private async request(method: string, params: JsonMap): Promise<unknown> {
    const url = this.build_url();
    const parsed = new URL(url);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new Error("server_url must use ws:// or wss://");
    }
    if (!parsed.hostname) {
      throw new Error("server_url is missing a host");
    }
    const requestId = newId();
    return new Promise((resolveRequest, rejectRequest) => {
      const ws = new WebSocket(url);
      const timeoutId = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        rejectRequest(new Error("Timed out waiting for T3 server response"));
      }, this.timeout);

      const cleanup = (): void => {
        clearTimeout(timeoutId);
        ws.onopen = null;
        ws.onerror = null;
        ws.onmessage = null;
        ws.onclose = null;
      };

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            id: requestId,
            body: { _tag: method, ...params },
          }),
        );
      };

      ws.onerror = () => {
        cleanup();
        rejectRequest(new Error("WebSocket request failed"));
      };

      ws.onmessage = (event) => {
        const raw = typeof event.data === "string" ? event.data : String(event.data);
        const message = JSON.parse(raw) as Record<string, unknown>;
        if (message.type === "push") {
          return;
        }
        if (message.id !== requestId) {
          return;
        }
        cleanup();
        try {
          ws.close();
        } catch {}
        if (message.error !== undefined) {
          const error = message.error as Record<string, unknown>;
          rejectRequest(new Error(typeof error?.message === "string" ? error.message : String(message.error)));
          return;
        }
        resolveRequest(message.result);
      };

      ws.onclose = () => {
        cleanup();
      };
    });
  }
}

export class T3Code {
  public readonly prefer_server: boolean;
  public readonly server: T3ServerClient;
  public readonly projects: ProjectsManager;
  public readonly threads: ThreadsManager;

  constructor(
    public readonly db_path = DEFAULT_DB_PATH,
    options: {
      server_url?: string;
      server_token?: string;
      server_timeout?: number;
      prefer_server?: boolean;
      discover_server?: boolean;
    } = {},
  ) {
    const resolved_server_url =
      options.server_url ??
      (options.discover_server === false ? undefined : (process.env.T3_CODE_SERVER_URL ?? findDefaultServerUrl()));
    this.prefer_server = options.prefer_server ?? (resolved_server_url !== undefined);
    this.assert_schema();
    this.server = new T3ServerClient(resolved_server_url, options.server_token, options.server_timeout ?? 60_000);
    this.projects = new ProjectsManager(this);
    this.threads = new ThreadsManager(this);
  }

  connect(): DatabaseSync {
    return new DatabaseSync(this.db_path);
  }

  private assert_schema(): void {
    if (!existsSync(this.db_path)) {
      throw new Error(`Database does not exist: ${this.db_path}. Point T3Code at an existing T3 state database.`);
    }
    const db = this.connect();
    try {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
      const tables = new Set(rows.map((row) => String(row.name)));
      const missing = REQUIRED_TABLES.filter((name) => !tables.has(name));
      if (missing.length > 0) {
        throw new Error(
          `Database schema is missing required tables: ${missing.join(", ")}. Point T3Code at an existing T3 state database.`,
        );
      }
    } finally {
      db.close();
    }
  }

  require_server_mutation(action: string): void {
    if (!this.server.enabled) {
      throw new Error(`${action} requires a configured T3 websocket server. Local SQLite mutation is not supported.`);
    }
  }

  unsupported_mutation(action: string): never {
    throw new Error(`${action} is not supported by this SDK in read-only mode.`);
  }

  project_from_row(row: Row): ProjectModel {
    const scripts = jsonLoads<Array<Record<string, unknown>>>(row.scripts_json, []).map((item) => ({
      id: String(item.id ?? ""),
      name: String(item.name ?? ""),
      command: String(item.command ?? ""),
      icon: String(item.icon ?? ""),
      run_on_worktree_create: Boolean(item.runOnWorktreeCreate),
    }));
    return new ProjectModel(
      String(row.project_id),
      String(row.title),
      String(row.workspace_root),
      row.default_model === null ? undefined : String(row.default_model ?? ""),
      scripts,
      String(row.created_at ?? ""),
      String(row.updated_at ?? ""),
      row.deleted_at === null ? undefined : (row.deleted_at as string | undefined),
      this,
    );
  }

  message_from_row(row: Row): Message {
    return {
      id: String(row.message_id),
      thread_id: String(row.thread_id),
      turn_id: row.turn_id === null ? undefined : (row.turn_id as string | undefined),
      role: String(row.role),
      text: String(row.text ?? ""),
      attachments: imageAttachmentsFromJson(row.attachments_json),
      streaming: Boolean(row.is_streaming),
      created_at: String(row.created_at ?? ""),
      updated_at: String(row.updated_at ?? ""),
    };
  }

  plan_from_row(row: Row): ProposedPlan {
    return {
      id: String(row.plan_id),
      thread_id: String(row.thread_id),
      turn_id: row.turn_id === null ? undefined : (row.turn_id as string | undefined),
      plan_markdown: String(row.plan_markdown),
      implemented_at: row.implemented_at === null ? undefined : (row.implemented_at as string | undefined),
      implementation_thread_id:
        row.implementation_thread_id === null ? undefined : (row.implementation_thread_id as string | undefined),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  activity_from_row(row: Row): ThreadActivity {
    return {
      id: String(row.activity_id),
      thread_id: String(row.thread_id),
      turn_id: row.turn_id === null ? undefined : (row.turn_id as string | undefined),
      tone: String(row.tone),
      kind: String(row.kind),
      summary: String(row.summary),
      payload: jsonLoads<JsonMap>(row.payload_json, {}),
      sequence: row.sequence === null || row.sequence === undefined ? undefined : Number(row.sequence),
      created_at: String(row.created_at),
    };
  }

  session_from_row(row: Row): Session {
    return {
      thread_id: String(row.thread_id),
      status: String(row.status),
      provider_name: row.provider_name === null ? undefined : (row.provider_name as string | undefined),
      runtime_mode: String(row.runtime_mode ?? DEFAULT_RUNTIME_MODE),
      active_turn_id: row.active_turn_id === null ? undefined : (row.active_turn_id as string | undefined),
      last_error: row.last_error === null ? undefined : (row.last_error as string | undefined),
      updated_at: String(row.updated_at),
    };
  }

  approval_from_row(row: Row): PendingApproval {
    return {
      request_id: String(row.request_id),
      thread_id: String(row.thread_id),
      turn_id: row.turn_id === null ? undefined : (row.turn_id as string | undefined),
      status: String(row.status),
      decision: row.decision === null ? undefined : (row.decision as string | undefined),
      created_at: String(row.created_at),
      resolved_at: row.resolved_at === null ? undefined : (row.resolved_at as string | undefined),
    };
  }

  turn_from_row(row: Row): Turn {
    return {
      thread_id: String(row.thread_id),
      turn_id: row.turn_id === null ? undefined : (row.turn_id as string | undefined),
      pending_message_id: row.pending_message_id === null ? undefined : (row.pending_message_id as string | undefined),
      source_proposed_plan_thread_id:
        row.source_proposed_plan_thread_id === null
          ? undefined
          : (row.source_proposed_plan_thread_id as string | undefined),
      source_proposed_plan_id:
        row.source_proposed_plan_id === null ? undefined : (row.source_proposed_plan_id as string | undefined),
      assistant_message_id:
        row.assistant_message_id === null ? undefined : (row.assistant_message_id as string | undefined),
      state: String(row.state),
      requested_at: String(row.requested_at),
      started_at: row.started_at === null ? undefined : (row.started_at as string | undefined),
      completed_at: row.completed_at === null ? undefined : (row.completed_at as string | undefined),
      checkpoint_turn_count:
        row.checkpoint_turn_count === null || row.checkpoint_turn_count === undefined
          ? undefined
          : Number(row.checkpoint_turn_count),
      checkpoint_ref: row.checkpoint_ref === null ? undefined : (row.checkpoint_ref as string | undefined),
      checkpoint_status: row.checkpoint_status === null ? undefined : (row.checkpoint_status as string | undefined),
      checkpoint_files: checkpointFilesFromJson(row.checkpoint_files_json ?? "[]"),
    };
  }

  latest_turn_from_row(row: Row): LatestTurn {
    const state = ["running", "interrupted", "completed", "error"].includes(String(row.state))
      ? String(row.state)
      : "running";
    return {
      turn_id: String(row.turn_id),
      state,
      requested_at: String(row.requested_at),
      started_at: row.started_at === null ? undefined : (row.started_at as string | undefined),
      completed_at: row.completed_at === null ? undefined : (row.completed_at as string | undefined),
      assistant_message_id:
        row.assistant_message_id === null ? undefined : (row.assistant_message_id as string | undefined),
      source_proposed_plan_thread_id:
        row.source_proposed_plan_thread_id === null
          ? undefined
          : (row.source_proposed_plan_thread_id as string | undefined),
      source_proposed_plan_id:
        row.source_proposed_plan_id === null ? undefined : (row.source_proposed_plan_id as string | undefined),
    };
  }

  thread_from_row(db: DatabaseSync, row: Row): ThreadModel {
    const thread_id = String(row.thread_id);
    const messages = (db.prepare(`
      SELECT * FROM projection_thread_messages WHERE thread_id = ? ORDER BY created_at ASC, message_id ASC
    `).all(thread_id) as Row[]).map((entry) => this.message_from_row(entry));
    const proposed_plans = (db.prepare(`
      SELECT * FROM projection_thread_proposed_plans WHERE thread_id = ? ORDER BY created_at ASC, plan_id ASC
    `).all(thread_id) as Row[]).map((entry) => this.plan_from_row(entry));
    const activities = (db.prepare(`
      SELECT * FROM projection_thread_activities WHERE thread_id = ? ORDER BY created_at ASC, activity_id ASC
    `).all(thread_id) as Row[]).map((entry) => this.activity_from_row(entry));
    const sessionRow = db.prepare(`SELECT * FROM projection_thread_sessions WHERE thread_id = ?`).get(thread_id) as Row | undefined;
    const turns = (db.prepare(`
      SELECT * FROM projection_turns WHERE thread_id = ? ORDER BY requested_at ASC, row_id ASC
    `).all(thread_id) as Row[]).map((entry) => this.turn_from_row(entry));
    const checkpoints = turns
      .filter((turn) => turn.turn_id !== undefined && turn.checkpoint_turn_count !== undefined)
      .map((turn) => ({
        turn_id: turn.turn_id as string,
        checkpoint_turn_count: turn.checkpoint_turn_count as number,
        checkpoint_ref: turn.checkpoint_ref as string,
        status: turn.checkpoint_status as string,
        files: turn.checkpoint_files,
        assistant_message_id: turn.assistant_message_id,
        completed_at: turn.completed_at ?? turn.requested_at,
      }))
      .sort((a, b) => a.checkpoint_turn_count - b.checkpoint_turn_count);
    const approvals = (db.prepare(`
      SELECT * FROM projection_pending_approvals WHERE thread_id = ? ORDER BY created_at ASC, request_id ASC
    `).all(thread_id) as Row[]).map((entry) => this.approval_from_row(entry));
    let latestTurn: LatestTurn | undefined;
    if (row.latest_turn_id !== null && row.latest_turn_id !== undefined) {
      const latestTurnRow = db
        .prepare(`
          SELECT * FROM projection_turns WHERE thread_id = ? AND turn_id = ? LIMIT 1
        `)
        .get(thread_id, String(row.latest_turn_id)) as Row | undefined;
      if (latestTurnRow) {
        latestTurn = this.latest_turn_from_row(latestTurnRow);
      }
    }
    return new ThreadModel(
      thread_id,
      String(row.project_id),
      String(row.title),
      String(row.model),
      String(row.runtime_mode ?? DEFAULT_RUNTIME_MODE),
      String(row.interaction_mode ?? DEFAULT_INTERACTION_MODE),
      row.branch === null ? undefined : (row.branch as string | undefined),
      row.worktree_path === null ? undefined : (row.worktree_path as string | undefined),
      latestTurn,
      messages,
      proposed_plans,
      activities,
      checkpoints,
      turns,
      approvals,
      sessionRow ? this.session_from_row(sessionRow) : undefined,
      String(row.created_at ?? ""),
      String(row.updated_at ?? ""),
      row.deleted_at === null ? undefined : (row.deleted_at as string | undefined),
      this,
    );
  }

  _get_project(project_id: string, include_deleted = false): ProjectModel | undefined {
    const db = this.connect();
    try {
      let sql = "SELECT * FROM projection_projects WHERE project_id = ?";
      if (!include_deleted) {
        sql += " AND deleted_at IS NULL";
      }
      const row = db.prepare(sql).get(trimmed(project_id, "project_id")) as Row | undefined;
      return row ? this.project_from_row(row) : undefined;
    } finally {
      db.close();
    }
  }

  _require_project(project_id: string): ProjectModel {
    const project = this._get_project(project_id, true);
    if (!project) {
      throw new Error(`Project '${project_id}' does not exist`);
    }
    return project;
  }

  _get_thread(thread_id: string, include_deleted = false): ThreadModel | undefined {
    const db = this.connect();
    try {
      let sql = "SELECT * FROM projection_threads WHERE thread_id = ?";
      if (!include_deleted) {
        sql += " AND deleted_at IS NULL";
      }
      const row = db.prepare(sql).get(trimmed(thread_id, "thread_id")) as Row | undefined;
      return row ? this.thread_from_row(db, row) : undefined;
    } finally {
      db.close();
    }
  }

  _require_thread(thread_id: string): ThreadModel {
    const thread = this._get_thread(thread_id, true);
    if (!thread) {
      throw new Error(`Thread '${thread_id}' does not exist`);
    }
    return thread;
  }

  private async wait_for_row(sql: string, params: unknown[], timeout = 5_000): Promise<Row | undefined> {
    const deadline = Date.now() + timeout;
    while (Date.now() <= deadline) {
      const db = this.connect();
      try {
        const row = db.prepare(sql).get(...(params as [])) as Row | undefined;
        if (row) {
          return row;
        }
      } finally {
        db.close();
      }
      await sleep(25);
    }
    return undefined;
  }

  async _wait_for_project(project_id: string, timeout?: number): Promise<ProjectModel | undefined> {
    const row = await this.wait_for_row("SELECT * FROM projection_projects WHERE project_id = ?", [project_id], timeout);
    return row ? this.project_from_row(row) : undefined;
  }

  async _wait_for_project_deleted(project_id: string, timeout?: number): Promise<ProjectModel | undefined> {
    const row = await this.wait_for_row(
      "SELECT * FROM projection_projects WHERE project_id = ? AND deleted_at IS NOT NULL",
      [project_id],
      timeout,
    );
    return row ? this.project_from_row(row) : undefined;
  }

  async _wait_for_thread(thread_id: string, timeout?: number): Promise<ThreadModel | undefined> {
    const row = await this.wait_for_row("SELECT * FROM projection_threads WHERE thread_id = ?", [thread_id], timeout);
    if (!row) {
      return undefined;
    }
    const db = this.connect();
    try {
      const refreshed = db.prepare("SELECT * FROM projection_threads WHERE thread_id = ?").get(thread_id) as Row | undefined;
      return refreshed ? this.thread_from_row(db, refreshed) : undefined;
    } finally {
      db.close();
    }
  }

  async _wait_for_thread_deleted(thread_id: string, timeout?: number): Promise<ThreadModel | undefined> {
    const row = await this.wait_for_row(
      "SELECT * FROM projection_threads WHERE thread_id = ? AND deleted_at IS NOT NULL",
      [thread_id],
      timeout,
    );
    if (!row) {
      return undefined;
    }
    const db = this.connect();
    try {
      const refreshed = db
        .prepare("SELECT * FROM projection_threads WHERE thread_id = ? AND deleted_at IS NOT NULL")
        .get(thread_id) as Row | undefined;
      return refreshed ? this.thread_from_row(db, refreshed) : undefined;
    } finally {
      db.close();
    }
  }

  async _wait_for_message(message_id: string, timeout?: number): Promise<Message | undefined> {
    const row = await this.wait_for_row("SELECT * FROM projection_thread_messages WHERE message_id = ?", [message_id], timeout);
    return row ? this.message_from_row(row) : undefined;
  }

  async list_projects(): Promise<ProjectModel[]> {
    return this.projects.list();
  }

  async get_project(project_id: string): Promise<ProjectModel | undefined> {
    return this.projects.get(project_id);
  }

  async find_project(title: string): Promise<ProjectModel | undefined> {
    return this.projects.get_by_title(title);
  }

  async get_thread(thread_id: string): Promise<ThreadModel | undefined> {
    return this.threads.get(thread_id);
  }

  async find_thread(title: string, options: { project_id?: string } = {}): Promise<ThreadModel | undefined> {
    const normalized = trimmed(title, "title");
    const threads = await this.threads.list(options.project_id ? { project_id: options.project_id } : {});
    return threads.find((thread) => thread.title === normalized);
  }

  async create_project(workspace_root: string, model = DEFAULT_MODEL): Promise<ProjectModel> {
    return this.projects.create(model ? { workspace_root, default_model: model } : { workspace_root });
  }

  async delete_project(project_id: string): Promise<void> {
    return this.projects.delete(project_id);
  }

  async create_thread(project_id: string, title = "New thread", model?: string): Promise<ThreadModel> {
    return this.projects.open(project_id).threads.create(model ? { title, model } : { title });
  }

  async list_threads(project_id: string): Promise<ThreadModel[]> {
    return this.projects.open(project_id).threads.list();
  }

  async list_messages(thread_id: string, limit = 50): Promise<Message[]> {
    return this.threads.open(thread_id).messages.list({ limit });
  }

  async list_activities(thread_id: string, limit = 50): Promise<ThreadActivity[]> {
    return this.threads.open(thread_id).activities.list({ limit });
  }

  async get_session(thread_id: string): Promise<Session | undefined> {
    return this.threads.open(thread_id).session.get();
  }

  async list_active_sessions(): Promise<Row[]> {
    const db = this.connect();
    try {
      return db.prepare(`
        SELECT * FROM provider_session_runtime WHERE status IN ('starting', 'ready', 'running')
      `).all() as Row[];
    } finally {
      db.close();
    }
  }
}

export class ProjectsManager {
  constructor(private readonly sdk: T3Code) {}

  async list(options: { include_deleted?: boolean } = {}): Promise<ProjectModel[]> {
    const db = this.sdk.connect();
    try {
      let sql = "SELECT * FROM projection_projects";
      if (!options.include_deleted) {
        sql += " WHERE deleted_at IS NULL";
      }
      sql += " ORDER BY created_at ASC, project_id ASC";
      return (db.prepare(sql).all() as Row[]).map((row) => this.sdk.project_from_row(row));
    } finally {
      db.close();
    }
  }

  async get(project_id: string, options: { include_deleted?: boolean } = {}): Promise<ProjectModel | undefined> {
    return this.sdk._get_project(project_id, options.include_deleted);
  }

  async get_by_title(title: string, options: { include_deleted?: boolean } = {}): Promise<ProjectModel | undefined> {
    const db = this.sdk.connect();
    try {
      let sql = "SELECT * FROM projection_projects WHERE title = ?";
      if (!options.include_deleted) {
        sql += " AND deleted_at IS NULL";
      }
      sql += " ORDER BY created_at ASC LIMIT 1";
      const row = db.prepare(sql).get(trimmed(title, "title")) as Row | undefined;
      return row ? this.sdk.project_from_row(row) : undefined;
    } finally {
      db.close();
    }
  }

  async get_by_workspace_root(workspace_root: string, options: { include_deleted?: boolean } = {}): Promise<ProjectModel | undefined> {
    const db = this.sdk.connect();
    try {
      let sql = "SELECT * FROM projection_projects WHERE workspace_root = ?";
      if (!options.include_deleted) {
        sql += " AND deleted_at IS NULL";
      }
      sql += " ORDER BY created_at ASC LIMIT 1";
      const row = db.prepare(sql).get(coercePath(workspace_root)) as Row | undefined;
      return row ? this.sdk.project_from_row(row) : undefined;
    } finally {
      db.close();
    }
  }

  open(project_id: string): ProjectHandle {
    this.sdk._require_project(project_id);
    return new ProjectHandle(this.sdk, trimmed(project_id, "project_id"));
  }

  async create(options: {
    workspace_root: string;
    title?: string;
    default_model?: string;
    scripts?: unknown[];
    create_initial_thread?: boolean;
    initial_thread_title?: string;
    initial_thread_model?: string;
    ensure_workspace_exists?: boolean;
    live?: boolean;
    timeout?: number;
  }): Promise<ProjectModel> {
    const workspace = coercePath(options.workspace_root);
    if (options.ensure_workspace_exists && !existsSync(workspace)) {
      throw new Error(`workspace_root does not exist: ${workspace}`);
    }
    if (options.live === false) {
      this.sdk.unsupported_mutation("project.create with live=false");
    }
    const normalized_title = optionalTrimmed(options.title, "title") ?? workspace.split("/").at(-1) ?? "Project";
    const normalized_model = optionalTrimmed(options.default_model ?? DEFAULT_MODEL, "default_model");
    const normalized_scripts = validateScripts(options.scripts);
    this.sdk.require_server_mutation("project.create");
    const project_id = newId();
    const created_at = utcNow();
    const command_id = newId();
    await this.sdk.server.dispatch_command({
      type: "project.create",
      commandId: command_id,
      projectId: project_id,
      title: normalized_title,
      workspaceRoot: workspace,
      defaultModel: normalized_model,
      createdAt: created_at,
    });
    let project = await this.sdk._wait_for_project(project_id, options.timeout);
    if (!project) {
      throw new Error("Project dispatch succeeded but the project was not visible in the database");
    }
    if (options.create_initial_thread ?? true) {
      await project.create_thread({
        title: options.initial_thread_title ?? "New thread",
        model: options.initial_thread_model ?? normalized_model,
        live: true,
        timeout: options.timeout,
      });
      project = this.sdk._require_project(project_id);
    }
    if (normalized_scripts.length > 0) {
      this.sdk.unsupported_mutation("project.create with scripts");
    }
    return project;
  }

  async get_or_create(options: {
    workspace_root: string;
    title?: string;
    default_model?: string;
    scripts?: unknown[];
    create_initial_thread?: boolean;
    initial_thread_title?: string;
    initial_thread_model?: string;
    ensure_workspace_exists?: boolean;
  }): Promise<ProjectModel> {
    const existing = await this.get_by_workspace_root(options.workspace_root);
    if (existing) {
      return existing;
    }
    return this.create(options);
  }

  async update(project_id: string, options: { title?: string; workspace_root?: string; default_model?: string; scripts?: unknown[] }): Promise<ProjectModel> {
    this.sdk._require_project(project_id);
    if (options.title !== undefined) {
      optionalTrimmed(options.title, "title");
    }
    if (options.workspace_root !== undefined) {
      coercePath(options.workspace_root);
    }
    if (options.default_model !== undefined) {
      optionalTrimmed(options.default_model, "default_model");
    }
    if (options.scripts !== undefined) {
      validateScripts(options.scripts);
    }
    this.sdk.unsupported_mutation("project.update");
  }

  async delete(project_id: string, options: { timeout?: number } = {}): Promise<void> {
    const project = this.sdk._require_project(project_id);
    if (project.deleted_at) {
      return;
    }
    this.sdk.require_server_mutation("project.delete");
    const deleted_at = utcNow();
    await this.sdk.server.dispatch_command({
      type: "project.delete",
      commandId: newId(),
      projectId: project.id,
      deletedAt: deleted_at,
    });
    const deleted = await this.sdk._wait_for_project_deleted(project.id, options.timeout);
    if (!deleted) {
      throw new Error("Project delete dispatch succeeded but the project was not marked deleted in the database");
    }
  }
}

export class ProjectHandle {
  public readonly threads: ProjectThreadsManager;
  public readonly files: ProjectFilesManager;

  constructor(private readonly sdk: T3Code, public readonly id: string) {
    this.threads = new ProjectThreadsManager(sdk, id);
    this.files = new ProjectFilesManager(sdk, id);
  }

  async get(): Promise<ProjectModel> {
    return this.sdk._require_project(this.id);
  }

  async refresh(): Promise<ProjectModel> {
    return this.get();
  }

  async update(options: { title?: string; workspace_root?: string; default_model?: string; scripts?: unknown[] }): Promise<ProjectModel> {
    return this.sdk.projects.update(this.id, options);
  }

  async delete(options: { timeout?: number } = {}): Promise<void> {
    return this.sdk.projects.delete(this.id, options);
  }
}

export class ProjectThreadsManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly project_id: string,
  ) {}

  async list(options: { include_deleted?: boolean } = {}): Promise<ThreadModel[]> {
    this.sdk._require_project(this.project_id);
    const db = this.sdk.connect();
    try {
      let sql = "SELECT * FROM projection_threads WHERE project_id = ?";
      if (!options.include_deleted) {
        sql += " AND deleted_at IS NULL";
      }
      sql += " ORDER BY created_at ASC, thread_id ASC";
      return (db.prepare(sql).all(this.project_id) as Row[]).map((row) => this.sdk.thread_from_row(db, row));
    } finally {
      db.close();
    }
  }

  async get(thread_id: string, options: { include_deleted?: boolean } = {}): Promise<ThreadModel | undefined> {
    const thread = this.sdk._get_thread(thread_id, options.include_deleted);
    if (!thread || thread.project_id !== this.project_id) {
      return undefined;
    }
    return thread;
  }

  open(thread_id: string): ThreadHandle {
    const thread = this.sdk._require_thread(thread_id);
    if (thread.project_id !== this.project_id) {
      throw new Error(`Thread '${thread_id}' does not belong to project '${this.project_id}'`);
    }
    return new ThreadHandle(this.sdk, thread_id);
  }

  async create(options: {
    title?: string;
    model?: string;
    runtime_mode?: string;
    interaction_mode?: string;
    branch?: string;
    worktree_path?: string;
    live?: boolean;
    timeout?: number;
  } = {}): Promise<ThreadModel> {
    const project = this.sdk._require_project(this.project_id);
    const normalized_title = trimmed(options.title ?? "New thread", "title");
    const normalized_model = optionalTrimmed(options.model, "model") ?? project.default_model ?? DEFAULT_MODEL;
    const normalized_runtime_mode = validateEnum(options.runtime_mode ?? DEFAULT_RUNTIME_MODE, "runtime_mode", RUNTIME_MODES);
    const normalized_interaction_mode = validateEnum(
      options.interaction_mode ?? DEFAULT_INTERACTION_MODE,
      "interaction_mode",
      INTERACTION_MODES,
    );
    const normalized_branch = optionalTrimmed(options.branch, "branch");
    const normalized_worktree_path = optionalTrimmed(options.worktree_path, "worktree_path");
    if (options.live === false) {
      this.sdk.unsupported_mutation("thread.create with live=false");
    }
    this.sdk.require_server_mutation("thread.create");
    const thread_id = newId();
    const created_at = utcNow();
    try {
      await this.sdk.server.dispatch_command({
        type: "thread.create",
        commandId: newId(),
        threadId: thread_id,
        projectId: project.id,
        title: normalized_title,
        model: normalized_model,
        runtimeMode: normalized_runtime_mode,
        interactionMode: normalized_interaction_mode,
        branch: normalized_branch ?? null,
        worktreePath: normalized_worktree_path ?? null,
        createdAt: created_at,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        message.includes("Orchestration command invariant failed (thread.create)") &&
        message.includes(`Project '${project.id}' does not exist`)
      ) {
        throw new Error(
          "Cannot create a live thread for a project that only exists in the T3 database locally but not on the server.",
        );
      }
      throw error;
    }
    const thread = await this.sdk._wait_for_thread(thread_id, options.timeout);
    if (!thread) {
      throw new Error("Thread dispatch succeeded but the thread was not visible in the database");
    }
    return thread;
  }

  async get_or_create(options: { title: string; model?: string }): Promise<ThreadModel> {
    const normalized_title = trimmed(options.title, "title");
    const threads = await this.list();
    const existing = threads.find((thread) => thread.title === normalized_title);
    if (existing) {
      return existing;
    }
    return this.create({ title: normalized_title, model: options.model });
  }
}

export class ProjectFilesManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly project_id: string,
  ) {}

  private workspace_root(): string {
    return this.sdk._require_project(this.project_id).workspace_root;
  }

  async search_entries(query: string, options: { limit?: number } = {}): Promise<ProjectSearchResult> {
    const normalized_query = trimmed(query, "query", { maxLength: MAX_QUERY_LENGTH }).toLowerCase();
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
      throw new Error(`limit must be between 1 and ${MAX_SEARCH_LIMIT}`);
    }
    const root = this.workspace_root();
    if (!existsSync(root)) {
      throw new Error(`workspace_root does not exist: ${root}`);
    }
    const matches: ProjectEntry[] = [];
    let total = 0;
    const walk = (current: string): void => {
      const names = readdirSync(current).sort();
      for (const name of names) {
        const fullPath = join(current, name);
        const rel = relative(root, fullPath).replaceAll("\\", "/");
        const haystack = `${rel} ${name}`.toLowerCase();
        if (normalized_query.includes("") && haystack.includes(normalized_query)) {
          total += 1;
          if (matches.length < limit) {
            const parent = rel.includes("/") ? rel.split("/").slice(0, -1).join("/") : undefined;
            matches.push({
              path: rel,
              kind: statSync(fullPath).isDirectory() ? "directory" : "file",
              parent_path: parent && parent !== "." ? parent : undefined,
            });
          }
        }
        if (statSync(fullPath).isDirectory()) {
          walk(fullPath);
        }
      }
    };
    walk(root);
    return { entries: matches, truncated: total > matches.length };
  }

  async write_file(relative_path_input: string, contents: string): Promise<FileWriteResult> {
    if (typeof contents !== "string") {
      throw new TypeError("contents must be a string");
    }
    const root = this.workspace_root();
    const target = relativePath(resolve(root), relative_path_input);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents, "utf8");
    return { relative_path: relative(resolve(root), target).replaceAll("\\", "/") };
  }
}

export class ThreadsManager {
  constructor(private readonly sdk: T3Code) {}

  async list(options: { project_id?: string; include_deleted?: boolean } = {}): Promise<ThreadModel[]> {
    const db = this.sdk.connect();
    try {
      let sql = "SELECT * FROM projection_threads";
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (options.project_id !== undefined) {
        clauses.push("project_id = ?");
        params.push(trimmed(options.project_id, "project_id"));
      }
      if (!options.include_deleted) {
        clauses.push("deleted_at IS NULL");
      }
      if (clauses.length > 0) {
        sql += ` WHERE ${clauses.join(" AND ")}`;
      }
      sql += " ORDER BY created_at ASC, thread_id ASC";
      return (db.prepare(sql).all(...(params as [])) as Row[]).map((row) => this.sdk.thread_from_row(db, row));
    } finally {
      db.close();
    }
  }

  async get(thread_id: string, options: { include_deleted?: boolean } = {}): Promise<ThreadModel | undefined> {
    return this.sdk._get_thread(thread_id, options.include_deleted);
  }

  open(thread_id: string): ThreadHandle {
    this.sdk._require_thread(thread_id);
    return new ThreadHandle(this.sdk, trimmed(thread_id, "thread_id"));
  }
}

export class ThreadHandle {
  public readonly messages: ThreadMessagesManager;
  public readonly activities: ThreadActivitiesManager;
  public readonly session: ThreadSessionManager;
  public readonly proposed_plans: ThreadProposedPlansManager;
  public readonly approvals: ThreadApprovalsManager;
  public readonly turns: ThreadTurnsManager;
  public readonly checkpoints: ThreadCheckpointsManager;

  constructor(
    private readonly sdk: T3Code,
    public readonly id: string,
  ) {
    this.messages = new ThreadMessagesManager(sdk, id);
    this.activities = new ThreadActivitiesManager(sdk, id);
    this.session = new ThreadSessionManager(sdk, id);
    this.proposed_plans = new ThreadProposedPlansManager(sdk, id);
    this.approvals = new ThreadApprovalsManager(sdk, id);
    this.turns = new ThreadTurnsManager(sdk, id);
    this.checkpoints = new ThreadCheckpointsManager(sdk, id);
  }

  async get(): Promise<ThreadModel> {
    return this.sdk._require_thread(this.id);
  }

  async refresh(): Promise<ThreadModel> {
    return this.get();
  }

  async update(options: { title?: string; model?: string; branch?: string; worktree_path?: string }): Promise<ThreadModel> {
    this.sdk._require_thread(this.id);
    if (options.title !== undefined) {
      optionalTrimmed(options.title, "title");
    }
    if (options.model !== undefined) {
      optionalTrimmed(options.model, "model");
    }
    if (options.branch !== undefined) {
      optionalTrimmed(options.branch, "branch");
    }
    if (options.worktree_path !== undefined) {
      optionalTrimmed(options.worktree_path, "worktree_path");
    }
    this.sdk.unsupported_mutation("thread.update");
  }

  async set_runtime_mode(runtime_mode: string): Promise<ThreadModel> {
    this.sdk._require_thread(this.id);
    validateEnum(runtime_mode, "runtime_mode", RUNTIME_MODES);
    this.sdk.unsupported_mutation("thread.set_runtime_mode");
  }

  async set_interaction_mode(interaction_mode: string): Promise<ThreadModel> {
    this.sdk._require_thread(this.id);
    validateEnum(interaction_mode, "interaction_mode", INTERACTION_MODES);
    this.sdk.unsupported_mutation("thread.set_interaction_mode");
  }

  async delete(options: { timeout?: number } = {}): Promise<void> {
    const thread = this.sdk._require_thread(this.id);
    if (thread.deleted_at) {
      return;
    }
    this.sdk.require_server_mutation("thread.delete");
    const deleted_at = utcNow();
    await this.sdk.server.dispatch_command({
      type: "thread.delete",
      commandId: newId(),
      threadId: thread.id,
      deletedAt: deleted_at,
    });
    const deleted = await this.sdk._wait_for_thread_deleted(thread.id, options.timeout);
    if (!deleted) {
      throw new Error("Thread delete dispatch succeeded but the thread was not marked deleted in the database");
    }
  }

  async run(
    text: string,
    options: {
      message_id?: string;
      attachments?: unknown[];
      provider?: string;
      model?: string;
      model_options?: JsonMap;
      provider_options?: JsonMap;
      assistant_delivery_mode?: string;
      source_proposed_plan_thread_id?: string;
      source_proposed_plan_id?: string;
      timeout?: number;
    } = {},
  ): Promise<Message> {
    const thread = this.sdk._require_thread(this.id);
    if (typeof text !== "string") {
      throw new TypeError("text must be a string");
    }
    if (!text.trim()) {
      throw new Error("text must be a non-empty string");
    }
    if (text.length > MAX_INPUT_CHARS) {
      throw new Error(`text must be at most ${MAX_INPUT_CHARS} characters`);
    }
    const normalized_provider = options.provider ? validateEnum(options.provider, "provider", PROVIDERS) : undefined;
    const normalized_model = optionalTrimmed(options.model, "model");
    const normalized_model_options = validateJsonMapping(options.model_options, "model_options");
    const normalized_provider_options = validateJsonMapping(options.provider_options, "provider_options");
    const normalized_delivery_mode = validateEnum(
      options.assistant_delivery_mode ?? DEFAULT_ASSISTANT_DELIVERY_MODE,
      "assistant_delivery_mode",
      ASSISTANT_DELIVERY_MODES,
    );
    const source_thread_id = optionalTrimmed(options.source_proposed_plan_thread_id, "source_proposed_plan_thread_id");
    const source_plan_id = optionalTrimmed(options.source_proposed_plan_id, "source_proposed_plan_id");
    if ((source_thread_id === undefined) !== (source_plan_id === undefined)) {
      throw new Error("source_proposed_plan_thread_id and source_proposed_plan_id must be provided together");
    }
    const message_id = optionalTrimmed(options.message_id, "message_id") ?? newId();
    const created_at = utcNow();
    await this.sdk.server.dispatch_command({
      type: "thread.turn.start",
      commandId: newId(),
      threadId: thread.id,
      message: {
        messageId: message_id,
        role: "user",
        text,
        attachments: validateLiveAttachments(options.attachments),
      },
      ...(normalized_provider ? { provider: normalized_provider } : {}),
      ...(normalized_model ? { model: normalized_model } : {}),
      ...(normalized_model_options ? { modelOptions: normalized_model_options } : {}),
      ...(normalized_provider_options ? { providerOptions: normalized_provider_options } : {}),
      assistantDeliveryMode: normalized_delivery_mode,
      runtimeMode: thread.runtime_mode,
      interactionMode: thread.interaction_mode,
      ...(source_thread_id && source_plan_id
        ? {
            sourceProposedPlan: {
              threadId: source_thread_id,
              planId: source_plan_id,
            },
          }
        : {}),
      createdAt: created_at,
    });
    const message = await this.sdk._wait_for_message(message_id, options.timeout);
    if (message) {
      return message;
    }
    return {
      id: message_id,
      thread_id: thread.id,
      turn_id: undefined,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      created_at,
      updated_at: created_at,
    };
  }
}

export class ThreadMessagesManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async list(options: { limit?: number } = {}): Promise<Message[]> {
    this.sdk._require_thread(this.thread_id);
    const db = this.sdk.connect();
    try {
      const rows = db.prepare(`
        SELECT * FROM projection_thread_messages WHERE thread_id = ? ORDER BY created_at ASC, message_id ASC
      `).all(this.thread_id) as Row[];
      const messages = rows.map((row) => this.sdk.message_from_row(row));
      if (options.limit === undefined) {
        return messages;
      }
      if (!Number.isInteger(options.limit) || (options.limit ?? 0) < 1) {
        throw new Error("limit must be a positive integer");
      }
      return messages.slice(-Number(options.limit));
    } finally {
      db.close();
    }
  }

  async send(
    text: string,
    options: {
      run?: boolean;
      message_id?: string;
      attachments?: unknown[];
      provider?: string;
      model?: string;
      model_options?: JsonMap;
      provider_options?: JsonMap;
      assistant_delivery_mode?: string;
      source_proposed_plan_thread_id?: string;
      source_proposed_plan_id?: string;
    } = {},
  ): Promise<Message> {
    return new ThreadHandle(this.sdk, this.thread_id).run(text, options);
  }

  async record_assistant(options: {
    turn_id: string;
    text: string;
    message_id?: string;
    attachments?: unknown[];
    streaming?: boolean;
  }): Promise<Message> {
    this.sdk._require_thread(this.thread_id);
    trimmed(options.turn_id, "turn_id");
    if (typeof options.text !== "string") {
      throw new TypeError("text must be a string");
    }
    validateAttachments(options.attachments);
    this.sdk.unsupported_mutation("thread.messages.record_assistant");
  }
}

export class ThreadActivitiesManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async list(options: { limit?: number } = {}): Promise<ThreadActivity[]> {
    const activities = this.sdk._require_thread(this.thread_id).activities;
    if (options.limit === undefined) {
      return activities;
    }
    if (!Number.isInteger(options.limit) || (options.limit ?? 0) < 1) {
      throw new Error("limit must be a positive integer");
    }
    return activities.slice(-Number(options.limit));
  }

  async append(options: {
    kind: string;
    summary: string;
    payload?: JsonMap;
    tone?: string;
    turn_id?: string;
    sequence?: number;
    activity_id?: string;
  }): Promise<ThreadActivity> {
    this.sdk._require_thread(this.thread_id);
    const normalized_payload = options.payload ?? {};
    trimmed(options.kind, "kind");
    trimmed(options.summary, "summary");
    if (typeof normalized_payload !== "object" || Array.isArray(normalized_payload)) {
      throw new TypeError("payload must be a dictionary");
    }
    validateEnum(options.tone ?? "info", "tone", ACTIVITY_TONES);
    optionalTrimmed(options.turn_id, "turn_id");
    if (options.sequence !== undefined && (!Number.isInteger(options.sequence) || options.sequence < 0)) {
      throw new Error("sequence must be a non-negative integer");
    }
    optionalTrimmed(options.activity_id, "activity_id");
    this.sdk.unsupported_mutation("thread.activities.append");
  }
}

export class ThreadSessionManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async get(): Promise<Session | undefined> {
    return this.sdk._require_thread(this.thread_id).session;
  }

  async set(options: {
    status: string;
    provider_name?: string;
    runtime_mode?: string;
    active_turn_id?: string;
    last_error?: string;
  }): Promise<Session> {
    const thread = this.sdk._require_thread(this.thread_id);
    validateEnum(options.status, "status", SESSION_STATUSES);
    optionalTrimmed(options.provider_name, "provider_name");
    if (options.runtime_mode !== undefined) {
      validateEnum(options.runtime_mode, "runtime_mode", RUNTIME_MODES);
    } else {
      void thread.runtime_mode;
    }
    optionalTrimmed(options.active_turn_id, "active_turn_id");
    if (options.last_error !== undefined) {
      optionalTrimmed(options.last_error, "last_error");
    }
    this.sdk.unsupported_mutation("thread.session.set");
  }

  async stop(): Promise<void> {
    this.sdk._require_thread(this.thread_id);
    this.sdk.unsupported_mutation("thread.session.stop");
  }
}

export class ThreadProposedPlansManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async list(): Promise<ProposedPlan[]> {
    return this.sdk._require_thread(this.thread_id).proposed_plans;
  }

  async upsert(
    plan_markdown: string,
    options: { plan_id?: string; turn_id?: string; implemented_at?: string; implementation_thread_id?: string } = {},
  ): Promise<ProposedPlan> {
    this.sdk._require_thread(this.thread_id);
    optionalTrimmed(options.plan_id, "plan_id");
    optionalTrimmed(options.turn_id, "turn_id");
    trimmed(plan_markdown, "plan_markdown");
    optionalTrimmed(options.implemented_at, "implemented_at");
    optionalTrimmed(options.implementation_thread_id, "implementation_thread_id");
    this.sdk.unsupported_mutation("thread.proposed_plans.upsert");
  }
}

export class ThreadApprovalsManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async list(options: { active_only?: boolean } = {}): Promise<PendingApproval[]> {
    const approvals = this.sdk._require_thread(this.thread_id).pending_approvals;
    return options.active_only ? approvals.filter((approval) => approval.status === "pending") : approvals;
  }

  async respond(request_id: string, decision: string): Promise<PendingApproval> {
    this.sdk._require_thread(this.thread_id);
    trimmed(request_id, "request_id");
    validateEnum(decision, "decision", APPROVAL_DECISIONS);
    this.sdk.unsupported_mutation("thread.approvals.respond");
  }

  async respond_to_user_input(request_id: string, answers: JsonMap): Promise<void> {
    this.sdk._require_thread(this.thread_id);
    trimmed(request_id, "request_id");
    if (typeof answers !== "object" || answers === null || Array.isArray(answers)) {
      throw new TypeError("answers must be a dictionary");
    }
    this.sdk.unsupported_mutation("thread.approvals.respond_to_user_input");
  }
}

export class ThreadTurnsManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async list(): Promise<Turn[]> {
    return this.sdk._require_thread(this.thread_id).turns;
  }

  async interrupt(options: { turn_id?: string } = {}): Promise<Turn> {
    this.sdk._require_thread(this.thread_id);
    optionalTrimmed(options.turn_id, "turn_id");
    this.sdk.unsupported_mutation("thread.turns.interrupt");
  }

  async complete_diff(options: {
    turn_id: string;
    checkpoint_turn_count: number;
    checkpoint_ref: string;
    status: string;
    files?: Array<Record<string, unknown>>;
    assistant_message_id?: string;
    completed_at?: string;
  }): Promise<Turn> {
    this.sdk._require_thread(this.thread_id);
    trimmed(options.turn_id, "turn_id");
    if (!Number.isInteger(options.checkpoint_turn_count) || options.checkpoint_turn_count < 0) {
      throw new Error("checkpoint_turn_count must be a non-negative integer");
    }
    trimmed(options.checkpoint_ref, "checkpoint_ref");
    validateEnum(options.status, "status", new Set(["ready", "missing", "error"]));
    optionalTrimmed(options.assistant_message_id, "assistant_message_id");
    optionalTrimmed(options.completed_at, "completed_at");
    (options.files ?? []).map((item, index) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new TypeError(`files[${index}] must be a dictionary`);
      }
      const additions = (item as Record<string, unknown>).additions;
      const deletions = (item as Record<string, unknown>).deletions;
      if (!Number.isInteger(additions) || Number(additions) < 0) {
        throw new Error("checkpoint file additions must be a non-negative integer");
      }
      if (!Number.isInteger(deletions) || Number(deletions) < 0) {
        throw new Error("checkpoint file deletions must be a non-negative integer");
      }
      return {
        path: trimmed((item as Record<string, unknown>).path ?? "", "files.path"),
        kind: trimmed((item as Record<string, unknown>).kind ?? "", "files.kind"),
        additions: Number(additions),
        deletions: Number(deletions),
      };
    });
    this.sdk.unsupported_mutation("thread.turns.complete_diff");
  }
}

export class ThreadCheckpointsManager {
  constructor(
    private readonly sdk: T3Code,
    private readonly thread_id: string,
  ) {}

  async list(): Promise<CheckpointSummary[]> {
    return this.sdk._require_thread(this.thread_id).checkpoints;
  }

  async revert(turn_count: number): Promise<ThreadModel> {
    if (!Number.isInteger(turn_count) || turn_count < 0) {
      throw new Error("turn_count must be a non-negative integer");
    }
    this.sdk._require_thread(this.thread_id);
    this.sdk.unsupported_mutation("thread.checkpoints.revert");
  }
}

export const T3 = T3Code;
