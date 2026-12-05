# MCP tool reference

[README](../README.md) | [Configuration](configuration.md) | [Internals](internals.md)

If you're calling the MCP from a host, use the tool names it shows for
this server. Some hosts include the server name in each tool ID. The
argument tables below use `?` for optional fields, and all IDs and prompts
are strings. The [workflow reference](workflows.md#tools) covers the tools
that operate on a whole ruleset.

## Reading responses

Check `isError` first, keeping any IDs and other details that came back
with a failed call. A panel can start some of its members before it runs
into trouble. You'll want their IDs to see who's already working before
you try the call again.

The tables describe `structuredContent`, which you can read field by field.
Hosts that show text use `content[].text`. Keep the `panel_id` for the group
and the `task_id` for each worker. A successful `panel_result` call means
the server read the saved report, so check the member's status and the turn
heading to see how the assignment itself went.

## Discover and start

### `panel_models`

Call with `{}` to get `{ models: ModelInfo[] }`, with `providerID`, `id`,
`variants`, and `aliases` on each row and optional `name` and `family` fields.

When you pick a model from the catalog, copy its `providerID` and `id` from
`structuredContent.models[]` into `members[].model`. The supervisor keeps the
list for 60 seconds, and you can try a turn to see whether your account can
use the model. The `variants` array holds display names with an ID fallback.
See [model selection](configuration.md#model-selection) before setting a
runtime variant.

### `spawn_agent`

Pass the assignment in `packet` and the directory where the worker should
run in `workdir`. For `agent`, choose a saved profile or describe the worker
you want for this run.

| Agent | Fields |
| --- | --- |
| Saved OpenCode profile | `{ profile, name?, model? }`. Give the OpenCode ID, such as `team/reviewer`. The task name defaults to the last part of that ID. Pass `model` here to run the profile with a different model. |
| Inline | `{ name, model, system?, description?, permission_preset?, permissions? }`. These use the panel member field shapes. |

The packet and workdir belong at the top level in both forms. The optional
timers are non-negative seconds, with defaults of 3600 for `linger_secs` and
300 for `stall_secs`. See [single agents](configuration.md#single-agents) for
the file locations and permission rules.

On success, read `{ task_id, panel_id, name, pid, out_dir, manifest_path }`.
The direct `task_id` works with `panel_status`, `panel_result`, `panel_send`,
and `panel_cancel`. The `panel_id` groups this run for lookup and cleanup.
If launch fails after the manifest was written, check `isError` and the
assigned IDs before retrying. The PID is absent if the process never started.
Profile lookup happens in the worker. A missing profile or model shows up
in `panel_status.last_error` at turn 0.

### `spawn_panel`

Pass `packet`, `workdir`, and a nonempty `members` array. Optional numeric
timers are `linger_secs` (default `3600`) and `stall_secs` (default `300`).
See the [member fields and example](configuration.md#spawning-members).

The response is `{ panel_id, manifest_path, spawned }`. Each entry in
`spawned` has `task_id`, `panel_id`, `name`, numeric `pid`, and `out_dir`.
The call returns once the processes are created, so check status to see how
far they get through SDK startup and the first turn.

If the supervisor starts one reviewer and then fails to start the next,
it returns `isError` with the same fields and the list of members it did
start. Check those task IDs before trying again. The supervisor assigns
IDs to the whole group before it launches anyone, so even the member that
failed to start has an entry in the manifest. If the supervisor couldn't
create the manifest in the first place, you may get only an error message.

## Watch and collect

The MCP catalog marks these five tools as read-only. Your host decides how to
use that annotation for approvals.

| Tool | Input | Output |
| --- | --- | --- |
| `panel_list` | `{ panel_id? }` | `{ tasks: TaskInfo[] }` |
| `panel_status` | `{ task_id }` | One `TaskInfo` object |
| `panel_overview` | `{ panel_id }` | `{ panel_id, tasks: TaskInfo[] }` |
| `panel_result` | `{ task_id }` | One `MemberResult` object |
| `panel_results` | `{ panel_id }` | `{ panel_id, results: MemberResult[] }` |

### Task status

Every `TaskInfo` gives you a `task_id`, an `out_dir`, and the four flags
`live`, `stale`, `terminal` and `resumable`. You may see a new worker in
the list before it has written its first status. At `ready` the OpenCode
session exists and the first prompt is about to run.

| Where to look | Fields you may see |
| --- | --- |
| Launch details | `panel_id`, `name`, `model`, `workdir`, `pid` and `spawned_at`. A named run also has `profile`, and the worker reports its model once it resolves the profile. |
| Latest turn | `session_id`, `status`, `turn`, `updated_at`, `last_activity_at` and `last_error`. |
| Time left for a follow-up | `linger_expires_at` on a live worker in `ready`, `idle` or `error`. |

A dead worker is terminal even if its last saved status says `running`.
When looking up a panel, `panel_list` returns `tasks: []` if no directories
match a valid ID. Both `panel_overview` and `panel_results` report an error
for a panel with no discoverable members, as do the single-task tools for
an unknown task. The [runner status reference](internals.md#runner-status)
gives the rules behind the flags.

### Member results

`MemberResult` includes `task_id`, optional `status` and `last_error`, and a
`result` string with the saved `result.md` contents. If the file doesn't
exist yet, `result` is `""` and the text view says “no output yet.”

The result contains captured text from all saved turns. Use a status tool
for liveness and turn counters. See [turn capture](internals.md#turn-capture)
for what the runner can save when an output is late or missing.

## Continue

| Tool | Input | Output |
| --- | --- | --- |
| `panel_send` | `{ task_id, text }` | `{ task_id, queued }` |
| `panel_broadcast` | `{ panel_id, text }` | `{ panel_id, queued: [{ task_id, queued }] }` |

If you send another question while a reviewer is reading files, the
supervisor can queue it for the next turn. It checks that the PID is live
and that the worker has neither exited nor been cancelled. This allows
you to queue a question during a running turn even when `resumable` is
false.

For example, `queued: "followup-1"` means the supervisor wrote
`followup-1.txt` in the worker's inbox. Note the current turn when you
send the question and look for a later turn in `panel_result` to see
whether the worker answered. Writing to the inbox leaves the linger
deadline unchanged, and a worker can exit with a question still in its inbox.

With `panel_broadcast` the supervisor queues the prompt separately for
each eligible member. It reports an error if none qualify. If it stops
partway through the panel, check which workers already have the question
before retrying, or they may receive it twice.
[How the supervisor writes follow-ups](internals.md#multi-process-safe-follow-ups)

## Stop and clean up

### `panel_cancel` and `panel_cancel_panel`

| Tool | Input | Output |
| --- | --- | --- |
| `panel_cancel` | `{ task_id }` | One `CancelResult` object |
| `panel_cancel_panel` | `{ panel_id }` | `{ panel_id, results: CancelResult[] }` |

A `CancelResult` contains `task_id`, optional `status`, and three booleans.

- `process_stopped` reports that the supervisor observed the known PID stop.
- `cancellation_acknowledged` reports that the runner last wrote `cancelled`.
- `cancelled` is true when both conditions hold.

The supervisor waits up to ten seconds per member and may send `SIGTERM`.
It works through a panel one member at a time. A forced stop can leave
`status: "running"` and `cancelled: false` alongside `process_stopped: true`.
The response sets `isError: true` if the supervisor could not confirm a stop
for any target. See the
[cancellation sequence](internals.md#cancellation-state-machine).

### `panel_cleanup`

| Input | Default | Meaning |
| --- | --- | --- |
| `older_than_days?` | `7` | Non-negative cutoff. `0` accepts any known age at or before now. |
| `panel_id?` | All panels | Restrict cleanup to one panel. |
| `dry_run?` | `true` | Preview candidates and leave files in place. |

The response is `{ dry_run, deleted: string[], skipped: [{ panel_id, reason }] }`.
In a dry run, `deleted` lists the panels the server would remove.

Preview cleanup with `dry_run: true` and check the panel IDs in `deleted`.
For a panel to qualify, every discoverable member must be stopped and
terminal, with a known timestamp old enough to meet the cutoff. The
supervisor also skips unfinished spawns. When you set `dry_run: false`,
it removes the eligible task directories and panel manifests, leaving
the project workdirs and OpenCode sessions on disk.
[Cleanup eligibility](internals.md#cleanup-eligibility)
