---
name: t3-code-cli
description: Use this skill when someone needs to operate the `t3-code-cli` command-line tool to inspect T3 Code state, create or delete projects/threads, send messages, or start thread runs. Use it for command selection, flag choice, local SQLite vs websocket server behavior, JSON flag formatting, and examples of how to invoke `t3-code-cli` correctly.
---

# T3 Code CLI

This skill is for using the CLI, not for developing it.

The CLI prints JSON to stdout on success and writes short errors to stderr on failure.

## Command surface

The supported commands are:

- `project list`
- `project get`
- `project create`
- `project delete`
- `thread list`
- `thread get`
- `thread create`
- `thread delete`
- `thread run`
- `message send`
- `skill get`
- `skill install`

If a requested task needs anything outside that list, say the CLI does not expose it directly.

## How to choose the execution mode

Use local SQLite reads when the goal is to inspect existing T3 state:

- `project list`
- `project get`
- `thread list`
- `thread get`

Use websocket server mode for mutations:

- `project create`
- `project delete`
- `thread create`
- `thread delete`
- `thread run`
- `message send`

Important behavior:

- The CLI always expects a valid T3 state SQLite database. By default it uses `~/.t3/userdata/state.sqlite`.
- Override the database with `--db /path/to/state.sqlite`.
- Mutating commands need a configured websocket server.
- By default, live mutation commands auto-discover the active T3 websocket server URL from local T3 state, so `--server-url` is usually only needed to override that target.
- `--prefer-server` makes the CLI prefer server-backed behavior when both local DB access and server access are configured.
- `--local-only` explicitly disables live/server mutation for commands that accept it.
- `--live` explicitly requests server-backed mutation for commands that accept it.

## Global flags

These can appear on most commands when relevant:

- `--db PATH`: path to an existing T3 state database
- `--server-url URL`: override the auto-discovered websocket server endpoint for live mutations
- `--server-token TOKEN`: optional server auth token
- `--prefer-server`: prefer server-backed execution when available

## Command guide

### `project list`

Use to list visible projects from the local T3 database.

Example:

```bash
t3-code-cli project list
t3-code-cli project list --db ~/.t3/userdata/state.sqlite
```

### `project get`

Use to fetch one project by id.

Required flags:

- `--project-id ID`

Optional flags:

- `--include-deleted`

Example:

```bash
t3-code-cli project get --project-id proj_123
```

### `project create`

Use to create a new project, usually through the websocket server.

Required flags:

- `--workspace-root PATH`

Common optional flags:

- `--title TEXT`
- `--default-model MODEL`
- `--scripts JSON_ARRAY`
- `--no-initial-thread`
- `--initial-thread-title TEXT`
- `--initial-thread-model MODEL`
- `--ensure-workspace-exists`
- `--live`
- `--local-only`
- `--timeout MS`

Notes:

- `--scripts` must be valid JSON.
- `--ensure-workspace-exists` fails fast if the workspace path is missing.
- With current CLI behavior, local-only project creation is not supported.

Example:

```bash
t3-code-cli project create \
  --workspace-root ~/code/my-app \
  --title "My App" \
  --default-model gpt-5.4
```

Override example:

```bash
t3-code-cli project create \
  --server-url ws://127.0.0.1:3000 \
  --workspace-root ~/code/my-app
```

### `thread list`

Use to list threads, optionally filtered to one project.

Optional flags:

- `--project-id ID`
- `--include-deleted`

Example:

```bash
t3-code-cli thread list --project-id proj_123
```

### `project delete`

Use to soft-delete a project through the websocket server.

Required flags:

- `--project-id ID`

Common optional flags:

- `--timeout MS`

Example:

```bash
t3-code-cli project delete --project-id proj_123 --timeout 5000
```

### `thread get`

Use to fetch one thread by id.

Required flags:

- `--thread-id ID`

Optional flags:

- `--include-deleted`

Example:

```bash
t3-code-cli thread get --thread-id thread_123
```

### `thread create`

Use to create a thread inside an existing project.

Required flags:

- `--project-id ID`

Common optional flags:

- `--title TEXT`
- `--model MODEL`
- `--runtime-mode approval-required|full-access`
- `--interaction-mode default|plan`
- `--branch NAME`
- `--worktree-path PATH`
- `--live`
- `--local-only`
- `--timeout MS`

Notes:

- Live thread creation requires the project to exist on the server, not only in local SQLite.
- With current CLI behavior, local-only thread creation is not supported.

Example:

```bash
t3-code-cli thread create \
  --project-id proj_123 \
  --title "Bugfix pass" \
  --interaction-mode plan
```

### `thread delete`

Use to soft-delete a thread through the websocket server.

Required flags:

- `--thread-id ID`

Common optional flags:

- `--timeout MS`

Example:

```bash
t3-code-cli thread delete --thread-id thread_123 --timeout 5000
```

### `message send`

Use to append a user message to a thread. Add `--run` when you want it to start a run immediately.

Required flags:

- `--thread-id ID`
- `--text TEXT`

Common optional flags:

- `--run`
- `--message-id ID`
- `--attachments JSON_ARRAY`
- `--provider codex|claudeAgent`
- `--model MODEL`
- `--model-options JSON_OBJECT`
- `--provider-options JSON_OBJECT`
- `--assistant-delivery-mode buffered|streaming`

Example:

```bash
t3-code-cli message send \
  --thread-id thread_123 \
  --text "Summarize the failing tests and propose a fix" \
  --run
```

### `thread run`

Use to send a prompt and start a run on an existing thread in one step.

Required flags:

- `--thread-id ID`
- `--text TEXT`

Common optional flags:

- `--message-id ID`
- `--attachments JSON_ARRAY`
- `--provider codex|claudeAgent`
- `--model MODEL`
- `--model-options JSON_OBJECT`
- `--provider-options JSON_OBJECT`
- `--assistant-delivery-mode buffered|streaming`
- `--timeout MS`

Example:

```bash
t3-code-cli thread run \
  --thread-id thread_123 \
  --text "Implement the requested change and update tests"
```

### `skill get`

Use to read the nearest `SKILL.md` by walking upward from the current directory.

Optional flags:

- `--cwd PATH`

Example:

```bash
t3-code-cli skill get
t3-code-cli skill get --cwd ~/code/my-project/packages/api
```

### `skill install`

Use to install the packaged `t3-code-cli` skill into Claude Code's skill directories.

Optional flags:

- `--scope user|project`
- `--cwd PATH`
- `--source PATH`
- `--force`

Notes:

- User scope installs to `~/.claude/skills/t3-code-cli/SKILL.md`.
- Project scope installs to `.claude/skills/t3-code-cli/SKILL.md` under the selected working directory.
- `--force` overwrites an existing installed skill.

Example:

```bash
t3-code-cli skill install
t3-code-cli skill install --scope project --cwd ~/code/my-project
```

## JSON flag rules

These flags expect valid JSON strings:

- `--scripts`
- `--attachments`
- `--model-options`
- `--provider-options`

Use shell-safe quoting:

```bash
t3-code-cli thread run \
  --server-url ws://127.0.0.1:3000 \
  --thread-id thread_123 \
  --text "Run with custom options" \
  --model-options '{"reasoning_effort":"high"}'
```

## Common patterns

- Inspect local state first: use `project list`, `project get`, `thread list`, and `thread get`.
- Create a project, then create a thread under it, then use `thread run` for a one-shot prompt.
- Use `message send --run` when you want to preserve the distinction between adding a message and starting execution.
- Use `thread run` when you just want to submit prompt text to an existing thread immediately.

## Pitfalls

- The CLI does not currently expose every SDK capability.
- Mutations are not general local SQLite writes. They depend on server-backed orchestration.
- Boolean flags are presence-based. `--run` means true because it has no value after it.
- A flag that expects a value fails if it is provided without one.
- JSON flags must be syntactically valid JSON, not JavaScript object literals.

## Done criteria

- Recommend only commands the CLI actually supports.
- Include required ids and flags in examples.
- Distinguish read-only local DB usage from live server-backed mutations.
- Show JSON arguments with valid shell quoting when relevant.
