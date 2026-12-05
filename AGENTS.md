# Agent notes

## Runtime

Use Bun throughout this repository. From the checkout, run `bun install`
before the tests or typecheck, `bun <file>` for scripts, and `bunx <pkg> <cmd>`
for one-off tools. Bun already reads `.env`. Keep Node.js, `ts-node`, Jest,
Vitest, npm, Yarn, pnpm, `npx`, and dotenv out of the project workflow.

## Layout

Start with `index.ts` if you're working on a tool call. It runs the stdio
supervisor, registers tools and starts detached workers. Each `runner.ts`
process handles one member, while `models-list.ts` opens a short-lived
host for discovery. Both use `sdk-host.ts` to start the installed OpenCode
SDK. Shared helpers that do no I/O belong in `contracts.ts`.

For a workflow, follow the rules from `workflow-rules.ts` into
`workflow-engine.ts`, which runs the steps. The driver saves snapshots and
control records through `workflow-store.ts`, and `workflow-tools.ts`
exposes the eight workflow operations over MCP.

The technical reference lives in `docs/`. The host instructions in
`example_skills/` include copies for Codex, Devin, and Muse.

## Conventions

Keep persistent state under `~/.opencodev2-mcp/`, writing each state update
to a temporary file before renaming it into place. Validate member names,
task IDs and panel IDs as single path components before joining them to a
filesystem path. When a status field or tool reply changes, update the
header in `runner.ts` and the tool reference linked from `README.md`.

## Verification

```sh
bun test
bunx tsc --noEmit
bun test-mcp.ts
```

Run the unit tests and typecheck before calling a change done.
`contracts.test.ts` and `runner.test.ts` cover the shared helpers and
isolated filesystem behavior, while `workflow.test.ts` exercises rules,
handoffs, control and recovery. The third command makes live calls over
MCP stdio and needs provider access for the members it starts.

To choose the model yourself, `test-agent.ts` exercises saved and inline
agents, and `test-workflow.ts` follows a complete workflow over stdio.
For a read-only look at the text and structured parts of a reply, run
`bun check-structured.ts`.
