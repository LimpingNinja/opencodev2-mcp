# Agent notes

## Runtime

Use Bun throughout the repo.

- Run scripts with `bun <file>` and tests with `bun test`.
- Use `bun install` for dependencies and `bunx <pkg> <cmd>` for one-off tools.

Keep Node.js, `ts-node`, Jest, Vitest, npm, Yarn, pnpm, and `npx` out of this
workflow. Install dependencies before running the tests or typecheck.

Bun loads `.env` on its own, so leave dotenv out of the dependency list.

## Layout

- `index.ts` runs the stdio MCP supervisor, registers 12 tools, and starts
  detached runners.
- `runner.ts` runs one member in an embedded `@opencode/sdk` host.
- `contracts.ts` holds shared helpers with no I/O.
- `models-list.ts` lists models in a short-lived child process.
- `contracts.test.ts` and `runner.test.ts` cover helpers and isolated filesystem
  behavior.
- `test-mcp.ts` runs an end-to-end check over MCP stdio.
- `check-structured.ts` shows the text and structured parts of a read-only reply.
- `docs/` contains the technical reference.
- `example_skills/` contains examples for Codex, Devin, and Muse.

## Conventions

- Keep `contracts.ts` free of I/O so its helpers stay easy to test.
- Keep persistent state under `~/.opencodev2-mcp/`. Write state to a temporary
  file and rename it into place.
- Validate member names, task IDs, and panel IDs as single path components
  before joining them into filesystem paths.
- When status fields or tool outputs change, update the header docs in
  `runner.ts` and the tool reference in `README.md`.

## Verification

```sh
bun test
bunx tsc --noEmit
bun test-mcp.ts
```

Run the first two before calling the work done. If you're running the third,
have provider access ready for the members it starts over MCP stdio.
