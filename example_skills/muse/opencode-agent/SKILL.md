---
name: opencode-agent
description: Run one OpenCode v2 worker from Muse with spawn_agent when the user asks for a single OpenCode model, a saved OpenCode profile, or a follow-up on that worker's task.
---

# OpenCode Agent

For one OpenCode worker, call `spawn_agent` under the `opencodev2-panel`
server in Muse. A worker has its own task ID, so the user can come back
with another question about the files it read. A panel suits several
workers sharing an assignment, while an OpenCode workflow can decide
which worker goes next from the previous worker's report.

Use the full tool ID from Muse's session list, such as `mcp__opencodev2_panel.spawn_agent`. If the server is missing, check `muse mcp get opencodev2-panel` and ask the user to connect it. Use native Muse subagents for Claude-only models, Workflow or jobs that require Muse's shared tools or worktree isolation.

## Tool arguments and replies

Use the tool names as qualified by the host. Check `isError` first, then
read `structuredContent`, keeping any task or panel ID the server returned
with an error. If only `content` is visible, the text reply gives you the
fields you can report.

| Tool | Arguments | Structured reply |
| --- | --- | --- |
| `spawn_agent` | `{ agent, packet, workdir, linger_secs?, stall_secs? }` | `{ task_id, panel_id, name, pid?, out_dir, manifest_path }`. `pid` is absent if the process never started. |
| `panel_models` | `{}` | `{ models }`. Each row has `providerID`, `id`, and discovery metadata. |
| `panel_list` | `{}` or `{ panel_id }` | `{ tasks }`. An empty list is valid. |
| `panel_status` | `{ task_id }` | One task status object. |
| `panel_result` | `{ task_id }` | One result object with all captured turns. |
| `panel_send` | `{ task_id, text }` | `{ task_id, queued }`. |
| `panel_cancel` | `{ task_id }` | One cancellation result. |
| `panel_cleanup` | `{ panel_id?, older_than_days?, dry_run? }` | `{ dry_run, deleted, skipped }`. Each skip gives `panel_id` and `reason`. |

Keep the `task_id` to check or continue this worker, and the `panel_id` to
find its records or preview cleanup.

## Decide the agent form

A saved reviewer can bring its usual instructions and model to the job.
When the user needs a one-off role, put those details in the inline form.
Choose one row below and keep the call within the fields it accepts.

| Form | `agent` value | Use when |
| --- | --- | --- |
| Saved profile | `{ profile, name?, model? }` | The user names a saved OpenCode agent, or a reusable role exists for the job. |
| Inline | `{ name, model, system?, description?, permission_preset?, permissions? }` | One-off job with no saved profile. |

A saved `profile` is the agent's ID under `agents/` without its extension,
such as `team/reviewer`. Each part starts with a letter or digit and uses
1 to 128 ASCII letters, digits, dots, underscores or hyphens. The last
part supplies the default `name`. An inline `name` uses the same characters
in a single component. Put its role in `system` and set `permission_preset`
for the job. Both forms take `packet` and `workdir` at the top level.

## Resolve the model

Use the model pinned in the saved profile unless the user requested an
override. Otherwise call `mcp__opencodev2_panel.panel_models` with `{}` and match the
request against `id` and `aliases`. Pass the provider and exact requested
ID in `model: { providerID, id }`. Include `model.variant` only for a
known runtime variant the user requested. Discovery fields such as `family`,
`variants` and `aliases` belong in the catalog reply.

If several rows fit, ask which one the user means. If discovery fails or
has no match, report what it returned and check the provider setup before
launching anything. A first turn confirms whether the account can use its
chosen model, so keep the original ID with any error.

When the choice is open, offer two or three named models with the expected
cost or time trade-off and confirm any premium flagship choice. In Muse,
use `request_user_input` with header `Models`, ID `agent-models` and `(Recommended)` on the first option. If that tool is unavailable, ask in chat and wait for the answer.

## Build the packet

Fill in all five sections, in this order, before spawning. If an essential
input is missing, ask one focused question before spawning.

```text
Goal:
What the worker should do.

Context:
Absolute paths to read first, one per line.

Constraints:
- For read-only work, set permission_preset to readonly (inline) or use a
  read-only saved profile.
- Report only file contents, commands, and test results you actually checked.
- Add limits specific to the task.

Output format:
The exact headings or shape the worker should return.

Done criteria:
Checks the worker should meet before it finishes.
```

## Permissions

For an inline agent, always set `permission_preset` explicitly so the tool
rules match the packet.

For a file review, choose `readonly`. OpenCode then denies actions by
default and allows the reviewer to open files with `read` and search
with `glob` and `grep`. When the user asks for edits or commands, choose
`editor` (the server default) to allow `edit`, `shell`, `webfetch` and
`websearch` as well. OpenCode explicitly denies `external_directory` and
`subagent` under `editor`.

With `full`, OpenCode allows actions by default and still checks the
baseline read and edit rules and the final deny for `question`. If the
worker only needs one extra permission, you can grant it with a custom
rule on the preset you're already using.

```text
permission_preset -> custom permissions -> BASELINE_DENY -> question deny
```

Give custom rules in `permissions` as an ordered array of
`{ action, resource, effect }`. For `effect`, choose `allow` or `deny`.
The server rejects `ask` here. When the runner opens the session, it adds
the resolved rules after the agent and configuration rules. OpenCode uses
the last match, so it enforces the baseline file restrictions and the
final deny for `question`. Child sessions inherit the same policy. The headless runner converts any remaining
`ask` into an immediate deny and logs `permission_ask_denied` in
`events.jsonl`. Follow-ups carry prompt text only, so changing permissions
takes a new worker.

The stock `readonly` and `editor` presets hide wholly denied tools,
including `todowrite`, `skill`, generated MCP actions such as
`<server>_<tool>`, and Code Mode `execute` and its tools. Allow the named
action explicitly if the job needs it, for example
`{ "action": "shell", "resource": "bun test", "effect": "allow" }`.
The `edit` action includes writes and patches. For `shell`, `glob`, and
`grep`, the resource is the command, glob pattern, or search expression.

File rules inside the active Location or its non-root Git worktree use
paths relative to the workdir. Those can start with `../`. For example,
from `/work/repo/pkg`, a read of `/work/repo/src/main.ts` in the same
worktree checks `../src/main.ts`. `external_directory` applies outside
both boundaries, where file rules use absolute paths. Wildcards match
the whole resource. `*` includes slashes, `?` matches one character,
and character classes are unsupported.

`BASELINE_DENY` applies to `read` and `edit` for these globs.

```text
".env*", "**/.env*", "*.env"
"*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore"
"id_rsa*", "**/id_rsa*", "id_ed25519*", "**/id_ed25519*"
"id_ecdsa*", "**/id_ecdsa*", "id_dsa*", "**/id_dsa*"
"credentials*", "**/credentials*"
".netrc", "**/.netrc", ".npmrc", "**/.npmrc", ".pypirc", "**/.pypirc"
".git-credentials", "**/.git-credentials"
".ssh/**", "**/.ssh/**", ".aws/**", "**/.aws/**", ".gnupg/**", "**/.gnupg/**"
".docker/**", "**/.docker/**", ".kube/**", "**/.kube/**", "*.tfvars"
```

Keep secrets out of the checkout. These globs cover accidental reads and
edits, including broad matches such as `.env.example` and
`src/id_rsa_parser.ts`. Search results, an allowed shell, trusted plugins,
and symlinks can still expose files. Case-sensitive patterns can miss
`.ENV` and `x.KEY` on case-insensitive filesystems. The runner has no
filesystem sandbox.

Saved profiles use OpenCode's effective profile permissions, including
OpenCode defaults and project config, which can allow more than the
`editor` preset. The worker converts each native `ask` to `deny` in place.
The baseline secret read/edit denies and the question deny still come
last. A saved profile cannot take `permission_preset` or `permissions` in
the `spawn_agent` call. Edit the profile file when its rules need to change.

### Define a saved agent

For a project role, write `.opencode/agents/<id>.md` in the project. For a
personal role shared across projects, use
`~/.config/opencode/agents/<id>.md`. OpenCode also reads the `agents` map
in `opencode.jsonc`. Use the workdir whose project settings the user
wants. The Markdown body is the system prompt.

Save this as `.opencode/agents/team/reviewer.md` after filling in both
model placeholders. In the file, the model is
`"<providerID>/<modelID>"`, and a native variant goes after `#`.

```markdown
---
description: Reviews changes against the code and tests
mode: all
model: "<providerID>/<modelID>"
permissions:
  - { action: "*", resource: "*", effect: deny }
  - { action: read, resource: "*", effect: allow }
  - { action: glob, resource: "*", effect: allow }
  - { action: grep, resource: "*", effect: allow }
---

Trace each finding to the source and give the file and line. Mention any
part of the change that you could only check by running it.
```

Start it with a call like this.

```json
{
  "agent": { "profile": "team/reviewer" },
  "workdir": "/absolute/path/to/project",
  "packet": "Goal:\nRead src/queue.ts and its tests.\n\nContext:\n/absolute/path/to/project/src/queue.ts\n\nConstraints:\nRead files only. Cite what you saw.\n\nOutput format:\nFindings, then Verification limits.\n\nDone criteria:\nEvery finding cites a file and explains how to check it."
}
```

## Run procedure

Before starting the worker, tell the user which model or profile will run,
where it will work, which permissions apply and how long the timers are.
Use the project's absolute path unless the user supplies another workdir.
On Windows, `C:/work/project` is a valid absolute path. Check the name or
profile ID, the two model fields when supplied, and the five packet sections.

Set both timers in seconds at the top of the call. `linger_secs` defaults
to 3600 seconds between turns, though about 300 usually leaves enough time
to collect a one-off reply. `stall_secs` defaults to 300 seconds without
observed progress during a turn. If you choose 0, the worker has no time to wait.
Use finite, non-negative numbers for both timers.

Make one `mcp__opencodev2_panel.spawn_agent` call for the requested run. For an inline
review, fill in the provider and model IDs in this example.

```json
{
  "agent": {
    "name": "reviewer",
    "model": { "providerID": "<providerID>", "id": "<id>" },
    "system": "Review the documented launch steps for correctness.",
    "permission_preset": "readonly"
  },
  "workdir": "/absolute/path/to/project",
  "packet": "Goal:\nReview how the project is launched.\n\nContext:\n/absolute/path/to/project/README.md\n\nConstraints:\nRead files only. Cite what you saw.\n\nOutput format:\nFindings, then Verification limits.\n\nDone criteria:\nEvery finding cites a file and explains how to check it.",
  "linger_secs": 300,
  "stall_secs": 300
}
```

On success, save `task_id`, `panel_id`, `name`, `pid`, `out_dir` and
`manifest_path` and tell the user which worker started. If `isError` is
set, check the reply and manifest for assigned IDs. A worker may already
be running, so look it up with `panel_status` before retrying. The server
owns the manifest and updates it as each process starts.

## Watch the turn

Poll `mcp__opencodev2_panel.panel_status` with the saved `task_id` until
the requested turn finishes or the worker fails, stops, or needs input.
Poll about every 15 seconds for the first two minutes, every 30 seconds
through ten minutes, then once a minute. At an hour, report the worker
still pending and ask whether to keep watching. Give updates after spawn,
on status changes, and at one, five, and ten minutes, then every five
minutes if still busy. Include name, `task_id`, status, turn, liveness,
whether it can resume, and expiry when paused. Answer a status question
from the latest poll and continue watching.

Always check the returned `live`, `terminal`, `resumable`, and `stale`
flags. The worker can be visible before it has a `status` or `turn`. The
runner starts at turn 0 and increments `turn` before submitting each
prompt. Profile lookup happens in the worker, so a missing profile or
model appears in `panel_status.last_error` at turn 0.

| Status or flag | How to read it |
| --- | --- |
| `booting`, `ready` | Startup or a created session. The first turn is still pending. |
| `running` | A turn is in progress. A reported `turn` by itself only tells you which turn started. |
| `idle` at or beyond the requested turn | Read the matching `## Turn N` section to check that the worker returned the work. The first turn is `1`. |
| `error` | Read `last_error`. A live worker with `resumable: true` can take another prompt. Ask if the user wants to follow up, stop, or leave it paused. |
| `terminal: true`, including a dead PID | The worker can take no more prompts, even if its last snapshot says `running`. Check saved output for the requested turn before reporting it as unfinished. |
| `stale: true` | The supervisor has seen no recent progress. Note it once and keep polling for the runner's outcome. |

`linger_expires_at` can appear for a live worker in `ready`, `idle`, or
`error`. Check it along with `resumable` before sending another prompt.
Use `last_activity_at` for observed progress and `updated_at` for the
last status write when the fields are available.

If a native watcher is authorized and the run goes past ten minutes,
give the watcher the exact `task_id`, poll schedule, and status fields
above. Muse watchers can inherit MCP tools. If the watcher is
unavailable, keep polling in the main chat. Use its final status before
collecting the result.

## Collect the reply

Call `mcp__opencodev2_panel.panel_result` with the saved `task_id`. The
`result` string contains all captured `## Turn N` sections. A failed turn
can leave a gap in the headings. Find the exact section for the turn you
requested, even when a later section is present. An empty string,
placeholder, or missing turn section means there is no usable saved reply
for that turn. An `idle` status can come with a partial capture. Check
the reply against the packet's done criteria before quoting it.

Use the packet's headings in order and lead with the answer to the user's
question. Check each important claim against the files, commands or tests
the worker cited, and say which parts you could verify. Put the limits in
the packet's verification section, or under `Evidence and verification` if
it has no section for them.

Under `Run details`, include the `task_id`, `panel_id`, `manifest_path`,
worker name, model or profile and final status. If the worker can resume,
give `linger_expires_at` and the tools for asking another question or
stopping the session.

Preview old run files with `mcp__opencodev2_panel.panel_cleanup` using
this run's `panel_id` and the seven-day default dry run. Put the
candidate count in `Run details`. Get explicit approval before using
`dry_run: false`. Use the MCP tool to remove these server-owned files.

## Return to a run

- Recover the ID with `panel_list`, then call `panel_status` with the
  returned `task_id`. For an unknown ID, check the manifest and list
  again. Report an unresolved ID as unknown.
- For a follow-up, check `resumable` and `linger_expires_at`, then record
  the current `turn`. Call `panel_send` with `{ task_id, text }`. A
  `queued` token confirms publication. With no earlier prompts pending,
  turn `N + 1` is the turn to watch for. For example, if the worker was
  idle at turn 2, read `## Turn 3` after the follow-up. If other prompts
  are queued, account for them before assigning a turn number. Check for
  already queued prompts before retrying a send that only partly worked.
- When asked to stop, call `panel_cancel` with `{ task_id }`. Report
  whether `process_stopped: true`, which indicates the PID stopped.
  `cancellation_acknowledged` records the runner's saved acknowledgement.
  `cancelled` requires both. Report any unconfirmed stop even when the
  call also returned results.

## Check the connection

For a read-only connection check, call `panel_list` with `{}` and report
whether it returned a `tasks` array. An empty array is valid. Call
`panel_models` only if asked to check model discovery. To check
inference, spawn one inline `readonly` worker with a known expected
reply and a short linger window, and poll every few seconds. Confirm the
exact reply under `## Turn 1`, then stop the smoke worker with
`panel_cancel` and confirm the process stopped.
