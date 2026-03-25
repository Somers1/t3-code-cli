# t3-code-cli

TypeScript SDK and CLI for reading and mutating T3 Code state.

## Development

This repo uses Bun for package management, tests, and builds:

```bash
bun install
bun run typecheck
bun run test
bun run build
```

For the source CLI entrypoint, use the `dev` script:

```bash
bun run dev -- --help
bun run dev -- thread list --db ~/.t3/userdata/state.sqlite
```

`bun run src/cli.ts ...` is only suitable for commands that do not load the SQLite-backed SDK, such as `--help`, `skill get`, and `skill install`. Bun does not currently provide the `node:sqlite` builtin, so database-backed source commands must run through `bun run dev -- ...` instead.

For the built CLI, run:

```bash
bun run build
node dist/cli.mjs --help
```

Live mutation commands such as `project create`, `project delete`, `thread create`, `thread delete`, `thread run`, and `message send` auto-discover the active T3 websocket server URL from local T3 state by default. Pass `--server-url` only when you need to override that default target.
