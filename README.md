# opencodev2-mcp

This is an MCP server for running OpenCode v2 workers from a client such as
Codex. If you'd like two models to review the same patch, give them the same
files and prompt, then read their replies in the client you started from. You
can also give each member a different part of a job.

Your MCP client talks to the local supervisor over stdio, and the supervisor
starts each worker in its own Bun process with `@opencode/sdk` embedded.

## Quickstart

You need [Bun](https://bun.sh) and provider access set up in OpenCode v2.
The runners and model discovery use OpenCode's local database. See
[credentials and configuration](docs/configuration.md#credentials).

1. From your checkout, install the dependencies.

   ```sh
   bun install
   ```

2. If you're using Codex, register the server with the absolute path to your
   checkout. The [Codex setup](docs/configuration.md#codex) has the Windows
   command and instructions for installing the skill.

   ```sh
   codex mcp add opencodev2-panel -- bun /absolute/path/to/opencodev2-mcp/index.ts
   ```

   For a host that uses `mcpServers`, add this entry to its configuration.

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

   Use the absolute path to Bun if the host can't find it on `PATH`. OpenCode
   v2 uses [a different configuration format](docs/configuration.md#mcp-host-registration).

3. Open a new session in your host and call `panel_list`. If this is your
   first run, an empty task list is what you should see. You can then call
   `panel_models` to see which model IDs OpenCode knows about.

## How panels work

A panel has a shared `panel_id`, while each member has a `task_id`, its own
OpenCode session, and a pinned model. You can give each member its own system
prompt, permissions, packet, or working directory if the job calls for it.

The supervisor starts detached runners and keeps prompts, statuses, results,
and manifests under `~/.opencodev2-mcp/`. If you restart the MCP server, use
`panel_list` to find the runners again. You can still read saved results after a
runner exits, though you'll need to spawn a new member to send it more work.

When a runner goes `idle` after a turn, it waits up to `linger_secs` for another
prompt. If you leave the timer at its default, you have an hour to follow up.

## Using a panel

1. Start with `panel_models` and copy the `providerID` and `id` for each model
   you want to run. If you're trying a model for the first time, a small
   one-turn job will tell you whether your account can use it.
2. Write the packet in plain text, with the goal, the files to read, and any
   limits on the work. Tell the member what to return and how to check that
   it's done.
3. Call `spawn_panel` with the packet, an absolute `workdir`, and a `members`
   array. Each member needs a name and `model: { providerID, id }`, and you can
   use `system` to give it a role or set its `packet` to give it a different
   assignment. The [spawn example](docs/configuration.md#spawning-members) shows
   the whole call.
4. Poll `panel_overview` after spawning. At `idle` with `turn >= 1`, look in
   `panel_results` for the reply under `## Turn 1`. If a member exits early or
   reports `error`, check `last_error` and whether it's still live. When you
   have the replies, check anything important against the files or tests.
5. If you have a follow-up, check `resumable` and `linger_expires_at` before
   sending it, and keep the current turn number handy so you know which reply
   to look for next. You can request a stop with `panel_cancel_panel`.

Read-only members can share a checkout. If two members will be editing files,
give them separate checkouts or worktrees before spawning them. The supervisor
can make the directories, but you'll need to put the project files there.

If a model takes a while to say anything, give it a longer `stall_secs` when
you spawn it. The runner's default is 300 seconds without observed progress,
including the time before the first event. If `panel_overview` shows `stale`,
keep watching for the runner's own timeout result.

Use the MCP tools to queue follow-ups, even if you have more than one
supervisor running. Their inbox writes leave each other's prompts in place.

## Tools

See the [tool reference](docs/tools.md) for arguments and response fields.

| If you want to | Use |
| --- | --- |
| See available models | `panel_models` lists deduplicated models and caches the list for 60 seconds. |
| Start a run | `spawn_panel` returns the member IDs, `panel_id`, and `manifest_path`. |
| Find a run again | `panel_list` accepts an optional `panel_id` filter. |
| Check progress | `panel_status` for one task or `panel_overview` for the panel. |
| Read the saved replies | `panel_result` for one task or `panel_results` for the panel. Both include earlier turns. |
| Send another prompt | `panel_send` for one live member or `panel_broadcast` for eligible live members. |
| Request a stop | `panel_cancel` for one task or `panel_cancel_panel` for the panel. Both check whether the process stopped. |
| Clear out old panel files | `panel_cleanup` starts with a seven-day dry run and skips live members. Check the list before setting `dry_run: false`. |

## Permissions

A member's `permission_preset` sets the starting rules.

- `readonly` allows `read`, `glob`, and `grep`.
- `editor`, the default, also allows `edit`, `shell`, `webfetch`, and
  `websearch`, with explicit denies for `external_directory` and `subagent`.
- `full` starts by allowing every action and still applies the baseline file
  rules and the deny for `question`.

The supervisor assembles the rules in this order.

```text
permission_preset -> custom permissions -> BASELINE_DENY -> question deny
```

OpenCode uses the last matching rule. The runner applies the member's rules
at session creation, after agent and config rules. Child sessions inherit the
member's rules. OpenCode still loads providers, MCP servers, skills, and other
settings discovered in the workdir and its ancestors.

Custom permissions accept `allow` and `deny`. The runner denies requests that
would otherwise pause for approval. With the standard `readonly` and `editor`
presets, OpenCode hides tools denied across all resources. See
[permission details](docs/configuration.md#permissions) for the exact baseline
globs, matching rules, and how to grant specific actions.

The runner has no filesystem sandbox, so keep secrets out of the working copy.
The baseline globs cover accidental `read` and `edit` calls, and files may
still be reachable through search results, an allowed shell, or symlinks.

## Examples and further reading

- Example skills for [Codex](example_skills/codex/opencode-panel/SKILL.md),
  [Devin](example_skills/devin/opencode-panel/SKILL.md), and
  [Muse](example_skills/muse/opencode-panel/SKILL.md).
- [Configuration](docs/configuration.md) covers credentials, packets, working
  directories, and permissions.
- [Tool reference](docs/tools.md) lists all 12 tools and their response fields.
- [Internals](docs/internals.md) covers state files, runner lifecycle,
  cancellation, cleanup, and tests.

## Development

```sh
bun test
bunx tsc --noEmit
```

The unit tests run without a model connection. See [AGENTS.md](AGENTS.md) for
repository conventions and [integration checks](docs/internals.md#verification)
for the stdio smoke tests.

## License

MIT. See [LICENSE](LICENSE).
