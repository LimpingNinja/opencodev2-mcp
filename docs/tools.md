# MCP tool reference

[README](../README.md) | [Configuration](configuration.md) | [Internals](internals.md)

[index.ts](../index.ts) registers these 12 tools. Your host may add the server
name to the tool names. In the shapes below, `?` marks an optional field.
IDs and prompt text are strings.

## Reading responses

Tools put the text your host can display in `content[].text` and the data
your client can read field by field in `structuredContent`. The reply shapes
below describe the latter.

Check `isError` first and read any details the tool returned, especially
after a partial spawn or an unconfirmed cancellation. When `panel_result`
succeeds, check the member's status as well, since the saved turn might
have failed.

Save the IDs the server returns. Use `panel_id` for the group and `task_id`
for a single member.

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

### `spawn_panel`

Pass `packet`, `workdir`, and a nonempty `members` array. Optional numeric
timers are `linger_secs` (default `3600`) and `stall_secs` (default `300`).
See the [member fields and example](configuration.md#spawning-members).

The response is `{ panel_id, manifest_path, spawned }`. Each entry in
`spawned` has `task_id`, `panel_id`, `name`, numeric `pid`, and `out_dir`.
The call returns once the processes are created, so check status to see how
far they get through SDK startup and the first turn.

If spawning only partly works, the call sets `isError` and returns the same
shape with any members that got started. They may still be running, and you
can use the manifest to find IDs assigned to members the server never
started. A failure before manifest creation may come back as text alone.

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

`TaskInfo` always has `task_id`, `out_dir`, and four booleans: `live`, `stale`,
`terminal`, and `resumable`. It also includes these fields when available.

- Metadata fields are `panel_id`, `name`, `model`, `workdir`, `pid`, and
  `spawned_at`.
- Runner fields are `session_id`, `status`, `turn`, `updated_at`,
  `last_activity_at`, and `last_error`.
- Live members in `ready`, `idle`, or `error` have `linger_expires_at`.

Early or failed starts may have no runner snapshot. A dead member is terminal
even if its last snapshot says `running`. A member in `ready` has a session
and is about to start its first turn. See
[runner status](internals.md#runner-status) for the exact rules.

`panel_list` scans task directories. It returns `tasks: []` when nothing
matches, including for an unknown but valid `panel_id`. `panel_overview` and
`panel_results` return an error if the panel has no discoverable members.
A task-specific tool returns an error for an unknown task.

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

A `queued` token such as `followup-1` names the prompt just published,
without the `.txt` extension. A send requires a live PID and a status other
than `exited` or `cancelled`. It can queue behind a running turn even while
`resumable` is false.

Broadcast queues a prompt for each eligible live member and returns an error
if none qualify. After a partial failure, earlier members may already have
their prompts. Retrying can queue another copy. See
[follow-up publication](internals.md#multi-process-safe-follow-ups).

Record the current turn before sending and watch for a later one. A prompt
can stay queued when a runner exits. Queuing alone leaves the linger timer
as is.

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

Every discoverable member must be stopped, terminal, and old enough, with
a known timestamp. Cleanup skips unfinished spawns. It removes task
directories and manifests. Workdirs and OpenCode sessions stay on disk.
Check the dry run before setting `dry_run: false`. See
[cleanup eligibility](internals.md#cleanup-eligibility).
