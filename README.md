# opencodev2-mcp

If you already use OpenCode to review a patch, you can ask the same model
to look at your checkout from a Codex, Devin, or Claude Code chat. The
worker gets its own OpenCode session on your machine, and you get its reply
in the chat where you asked the question. If it finds a test that misses a
case, you can ask it to trace that case while you read the test yourself.

## Quickstart

You'll need [Bun](https://bun.sh) and a model you can already use in
OpenCode v2. To install the server's dependencies, open a terminal in
this checkout and run the following command.

```sh
bun install
```

In Codex, register the server with the full path to your copy of `index.ts`.
On Windows, the [PowerShell setup](docs/configuration.md#codex) also sets
`HOME` so the worker can find the account you use in OpenCode.

```sh
codex mcp add opencodev2-panel -- bun /absolute/path/to/opencodev2-mcp/index.ts
```

For a host that reads `mcpServers`, add the following entry to its existing
configuration, substituting the path to your checkout. If a desktop app
can't find Bun on `PATH`, give it the full path to the executable as well.
OpenCode v2 has its own [registration format](docs/configuration.md#mcp-host-registration).

```json
{
  "mcpServers": {
    "opencodev2-panel": {
      "command": "bun",
      "args": ["/absolute/path/to/opencodev2-mcp/index.ts"]
    }
  }
}
```

Open a fresh chat and ask for `panel_list`. On a new installation you'll
see an empty `tasks` array. From there, `panel_models` shows the provider
and model IDs you can use for your first call. If an account you expected
to see is missing, check [where the worker looks for it](docs/configuration.md#credentials).

## Running one agent

Suppose you've changed the retry logic in a queue and would like your usual
reviewer to look it over. If the reviewer lives in
`.opencode/agents/reviewer.md`, give `spawn_agent` its name, the project
directory, and the question you'd ask someone sitting at the same checkout.

```json
{
  "agent": { "profile": "reviewer" },
  "workdir": "/absolute/path/to/project",
  "packet": "Look at the retry loop in src/queue.ts. Can it submit the same item twice?"
}
```

Keep the `task_id` from the reply. When `panel_status` shows `idle` at
turn 1, `panel_result` will have a `## Turn 1` section where you can read
what the reviewer found. If it points out a path you'd like it to trace,
send your question to that same task with `panel_send`. By default the
worker waits an hour after a turn, so you have time to read the code yourself.

A saved profile can supply the model, role, and permissions. For a one-off
review you can put those settings in the call, or pass `agent.model` to try a
different model with a familiar profile. Both forms are in the
[single-agent guide](docs/configuration.md#single-agents).

## How panels work

For a second opinion on the queue, give two reviewers the same patch, or ask
one to trace the retry loop while the other checks what the tests cover.
You can find both reviewers by their shared `panel_id`, while each has its
own task ID, model, OpenCode session, and inbox. Your client talks to the
supervisor over one stdio connection, and the supervisor starts a separate
Bun process for each worker.

Read-only reviewers can work from the same checkout. If two members will
edit files, prepare a checkout or worktree for each writer before starting
the panel. The supervisor can create an empty directory at the path you give
it, so make sure the project files you want each writer to see are there.

## Using a panel

Pick each member's `providerID` and `id` from `panel_models`, then call
`spawn_panel` with an absolute `workdir`, a shared `packet`, and a `members`
array. Give each member a name and a `model`. The packet is the assignment
it will read, so include the files to inspect, the limits on edits, and what
you'd like back. A member's `system` sets its role, while its own `packet`
can replace the shared assignment. The [panel example](docs/configuration.md#spawning-members)
shows where those fields go.

Use `panel_overview` to see how the reviewers are doing. As each one reaches
`idle` at turn 1, you can read its reply in `panel_results` under `## Turn 1`.
If a member reports `error` or exits early, look at `last_error` and the
saved turn before deciding whether to try again. A slow first reply counts
toward the default 300-second `stall_secs` allowance. You can give a model
more time at launch. If you see `stale`, check back with `panel_overview` for the runner's
own timeout or completed turn.

If you come back in a new chat, `panel_list` will find the tasks again.
The supervisor saves the manifest, prompts, status, and replies under
`~/.opencodev2-mcp/`, where the results remain available after the runners
exit. For a follow-up, check `resumable` and `linger_expires_at` on the
member you want, note its current turn, and queue your question through
the MCP. Several supervisors can do this at the same time without replacing
one another's prompts. To stop the whole group, use `panel_cancel_panel`.

## Running a workflow

When one job depends on how another turns out, put the steps in
`.opencode/workflows/<name>.json`. A reviewer can send a draft back to the
writer, leave a question for you, or wait until several workers have
finished before reading their reports. The server keeps track of whose turn
it is while your chat is closed.

Check the file with `workflow_validate`, then give `workflow_start` the
assignment. Keep the `workflow_id` it returns so you can come back with
`workflow_status` and read a finished step with `workflow_result`. The
[workflow guide](docs/workflows.md) starts with a handoff you can try
without making a model call.

## Tools

See the [tool reference](docs/tools.md) for arguments and response fields.

| If you want to | Use |
| --- | --- |
| See available models | `panel_models` lists deduplicated models and caches the list for 60 seconds. |
| Start one agent | `spawn_agent` takes a saved profile or inline definition and returns `task_id` directly. |
| Start a panel | `spawn_panel` returns the member IDs, `panel_id`, and `manifest_path`. |
| Run or inspect a workflow | `workflow_start` returns a run ID. `workflow_status` shows the current step, visits, selected routes, worker IDs, and pending questions. See the [workflow tools](docs/workflows.md#tools). |
| Find a run again | `panel_list` accepts an optional `panel_id` filter. |
| Check progress | `panel_status` for one task or `panel_overview` for the panel. |
| Read the saved replies | `panel_result` for one task or `panel_results` for the panel. Both include earlier turns. |
| Send another prompt | `panel_send` for one live member or `panel_broadcast` for eligible live members. |
| Request a stop | `panel_cancel` for one task or `panel_cancel_panel` for the panel. Both check whether the process stopped. |
| Clear out old panel files | `panel_cleanup` starts with a seven-day dry run and skips live members. Check the list before setting `dry_run: false`. |

## Permissions

For a review, the `readonly` preset gives the worker `read`, `glob`, and
`grep`. The default `editor` preset also permits `edit`, `shell`, `webfetch`,
and `websearch`, and explicitly denies `external_directory` and `subagent`.
If you choose `full`, the worker starts with every action allowed. A saved
agent takes its starting permissions from its OpenCode profile, including
the defaults for anything you left open in the file.

For inline agents and panel members the supervisor assembles the rules in
the order shown below.

```text
permission_preset -> custom permissions -> BASELINE_DENY -> question deny
```

OpenCode takes the last matching rule. The runner applies the finished set
to the session after loading the agent and project configuration, and child
sessions inherit those rules. You can supply custom `allow` and `deny`
entries for individual tools. The worker denies any request still waiting
for approval, and the standard `readonly` and `editor` presets hide tools
denied for every resource.

Keep secrets out of the working copy. The baseline patterns catch common
key and credential files on direct reads and edits, while search results,
an allowed shell, or a symlink can still expose their contents. The
[configuration guide](docs/configuration.md#permissions) gives the exact
patterns and shows how file paths are matched.

## Examples and further reading

The example skills cover [one agent](example_skills/codex/opencode-agent/SKILL.md),
[a panel](example_skills/codex/opencode-panel/SKILL.md), and
[a workflow](example_skills/codex/opencode-workflow/SKILL.md) in Codex.
You'll find the same three jobs written for [Devin](example_skills/devin/)
and [Muse](example_skills/muse/) in their own directories.

If you're setting up a host, start with [configuration](docs/configuration.md).
When you need the fields a call accepts or returns, use the
[tool reference](docs/tools.md). For a run you're trying to recover, the
[internals guide](docs/internals.md) shows which files to inspect and what
the supervisor does when a worker stops.

## Development

```sh
bun test
bunx tsc --noEmit
```

The unit tests run without a model connection. See [AGENTS.md](AGENTS.md) for
repository conventions and [integration checks](docs/internals.md#verification)
for the stdio smoke tests.

## License

The project is available under the [MIT license](LICENSE).
