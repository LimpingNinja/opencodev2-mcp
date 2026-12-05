# opencodev2-mcp

You can run OpenCode v2 models from the chat where you're already working,
whether that's Codex, Devin or Claude Code. When you're tracking down a
bug, you can ask one model to follow the code and another to read the
tests. Each reviewer has its own OpenCode session on your machine, so if
one finds something interesting you can keep talking to that reviewer
about what it found.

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

Suppose you've got the same review open in two chats and you send a
follow-up from each. Could one question overwrite the other? You can try
this out as a code review of the MCP itself. Save the
[read-only reviewer](docs/configuration.md#single-agents) as
`.opencode/agents/team/reviewer.md` in this checkout, then call
`spawn_agent` with the full path to the checkout in `workdir`.

```json
{
  "agent": { "profile": "team/reviewer" },
  "workdir": "/absolute/path/to/opencodev2-mcp",
  "packet": "In index.ts, what happens if two callers try to write followup-1.txt at the same time? Show me where the second caller handles the collision."
}
```

Keep the `task_id` from the reply. When `panel_status` shows `idle` at
turn 1, `panel_result` will have a `## Turn 1` section where you can read
what the reviewer found. If it points out a path you'd like it to trace,
send your question to that same task with `panel_send`. By default the
worker waits an hour after a turn, so you have time to read the code yourself.

For a reviewer you use regularly, you can keep its instructions, model and
permissions together in the profile. For a one-off job you can write them
directly in the call. If all you want to change for this run is the model,
keep the profile and pass `agent.model` alongside its name.
[Writing a single-agent call](docs/configuration.md#single-agents)

## How panels work

You might also want to know whether anyone has tested that collision. With
a panel you can give one reviewer the inbox code and another the tests, and
read their answers side by side. The server starts a separate Bun process
and OpenCode session for each reviewer. You'll get a `panel_id` for the
pair and a `task_id` for each one, all through the same stdio connection.

Both reviewers can read the checkout you already have open. If you want
them to edit files at the same time, prepare a checkout or worktree for
each writer. The supervisor can create a missing directory, but you'll
need to put the project files there yourself.

## Using a panel

With this checkout open in your usual chat, you could ask for the review this way.

> Use two read-only OpenCode reviewers. Ask one to trace what happens in
> `index.ts` when two callers try to write the same follow-up. Ask the other
> to find the test for that case in `contracts.test.ts`. I'd like the
> function name and the test name so I can read them together.

When you make the call yourself, put “Can two callers overwrite each
other's follow-up?” in the shared `packet` so both reviewers know what
you're trying to find out. In the `system` field for `inbox`, ask where
the second caller saves its message when the filename it wants is
already taken. For `tests`, ask what the test reads back from each file.
[See both reviewers in the `spawn_panel` call](docs/configuration.md#spawning-members).

Use the `panel_id` with `panel_overview` to see how the review is coming
along. Once both reviewers show `idle` on turn 1, open `panel_results`
and read the `## Turn 1` reply under each `task_id`. To check their
answers, look for `publishFollowup` in `index.ts`, then look for `EEXIST`
in `contracts.test.ts`. Just below it you can see the test read back the
first caller's message after the second caller tried to use the same name.

If you'd like the test reviewer to explain what happens to the first
caller's text, use its `task_id` with `panel_send`. Check `resumable` and
`linger_expires_at` first, and note the current turn so you know which
reply to read. You can send the question from a new chat if you wish.
The supervisor keeps the manifest, prompts, status and replies under
`~/.opencodev2-mcp/`, and you can find the panel again with `panel_list`
even after the workers have exited.

If a reviewer seems quiet, check `panel_overview` again. The runner allows
300 seconds without progress by default, including the wait for the
model's first reply. For a slower model, set `stall_secs` when you start
the panel. If you see `stale`, check back for the runner's timeout or a
completed turn. On an error or early exit, read `last_error` and any saved
reply before you retry. When you're finished with both reviewers, you can
stop them together with `panel_cancel_panel`.

## Running a workflow

If the reviewer finds a problem and you'd like the writer to have another
go, you can put that arrangement in `.opencode/workflows/<name>.json`.
Choose how many times the writer may revise the draft and who should read
it if the last review still finds a problem. The server follows those
instructions between turns, even while your chat is closed.

Before starting any workers, check the file with `workflow_validate`.
When you're ready, pass your assignment to `workflow_start` and keep the
`workflow_id` from the reply. With that ID you can look in on a review
with `workflow_status` or read a finished pass with `workflow_result`.
If you'd like to try answering a question from another chat first, the
[workflow guide](docs/workflows.md) has a two-question example you can
run without a model.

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

For the two reviewers above, choose `readonly` so they can read files
and search the checkout with `read`, `glob` and `grep`. When you want a
worker to change code and run tests, the default `editor` permissions also
allow `edit`, `shell`, `webfetch` and `websearch`. OpenCode denies
`external_directory` and `subagent` under that preset. If you choose `full`,
the worker starts with permission to use every action. For a saved agent,
the worker reads the profile's permissions and uses the OpenCode defaults
for anything you left unspecified.

When you start an inline agent or a panel member, the supervisor assembles
its rules in the following order.

```text
permission_preset -> custom permissions -> BASELINE_DENY -> question deny
```

If you give an inline reviewer permission to run a particular command,
the worker includes that rule when it opens the session. OpenCode checks
the rules in order and uses the last match, so it still enforces the
baseline read and edit restrictions and the final deny for `question`.
Child sessions inherit the same rules. The worker denies requests that
would otherwise need approval, and OpenCode hides tools it denies for
every resource under the standard `readonly` and `editor` presets.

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
