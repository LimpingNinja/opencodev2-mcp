# Internals and lifecycle contracts

[README](../README.md) | [Configuration and permissions](configuration.md) | [Tool reference](tools.md)

For the implementation, start with [index.ts](../index.ts) for the supervisor,
[runner.ts](../runner.ts) for the worker, [contracts.ts](../contracts.ts) for
shared helpers, and [models-list.ts](../models-list.ts) for model discovery.

## Process model

```text
MCP host -> stdio -> index.ts (supervisor)
                       |
                       +-- detached Bun runner per member
                       |       +-- embedded OpenCode host + injected agent + session
                       |
                       +-- models-list.ts (short-lived discovery host)
```

The supervisor uses its own Bun executable (`process.execPath`) to start each
runner with `detached: true`, ignored stdio, and an inherited environment, then
calls `unref()` on the child. Inside the runner, an `@opencode/sdk` plugin
registers a hidden agent named `<name>--<task_id>` with the requested model.
The task ID lets you reuse display names across runs. The runner creates a
session in the member's workdir and enforces the resolved permissions there,
with a copy of the rules on the agent. The plugin turns any remaining
permission `ask` into `deny`.

The SDK runs in the child process without opening an HTTP listener, although
it can use the network to reach providers. The runners and model discovery
share `$HOME/.local/share/opencode/opencode.db`, with panel control files
stored separately.

A detached runner can stay up across an MCP restart, and the new supervisor
finds its tasks by reading the same files. You can still read saved results
from a runner that has since stopped. Start a new member when you need to
send more work after that.

## On-disk layout

```text
~/.opencodev2-mcp/
  panels/<panel_id>.json
  tasks/<task_id>/
    meta.json
    agent.json
    packet.md
    inbox/followup-1.txt
    inbox/followup-2.txt
    ...
    CANCEL
    status.json
    result.md
    events.jsonl
```

The server creates these files as it needs them, so a new or failed task may
have no result or status yet. Prompts and outputs are stored as plain text.
Protect the directory and redact sensitive content before sharing it.

### Supervisor files

| File | Contents |
| --- | --- |
| `meta.json` | `name`, `panel_id`, `model`, expanded `workdir`, `spawned_at`, `linger_secs`, `stall_secs`, and `pid` once known. |
| `agent.json` | `name`, optional `system` and `description`, `model: { id, providerID, variant? }`, `permission_preset` (informational), and the resolved `permissions` ruleset. |
| `packet.md` | Member's initial prompt: its packet override or the shared packet, as unparsed text. |
| `panels/<panel_id>.json` | `panel_id`, `spawned_at`, shared `packet`, original default `workdir`, timers, `status`, `complete`, `members`, and optional `error`. |

A manifest member records `task_id`, `panel_id`, `name`, `out_dir`, `model`,
expanded `workdir`, `spawn_state`, and `pid` when known. Manifest state is
`spawning`, `complete`, or `partial`. Each member's spawn state is `pending`,
`starting`, `started`, or `failed`. The manifest reaches `complete` when
spawning finishes, and you can use the runner status to check model turns.
Per-member packet overrides are in `packet.md`.

The manifest is written with all assigned IDs before any member starts, then
updated around each spawn. Preparation creates the task directory exclusively,
writes metadata, makes the inbox/workdir, writes inputs, and launches the runner.
Failures caught in this spawn loop return an MCP error with the panel identity,
manifest path, and members that may still be running. Failures before the
initial manifest is written may return only an error message.

Manifest and metadata updates use exclusive UUID temporary files followed by
rename. If a PID reached the manifest but not `meta.json`, task reads can fall
back to that manifest PID. A crash can leave `status: spawning` in the manifest.
Ordinary panel listing scans task directories. Find members that never got a
directory in the manifest.

### Runner status

`status.json` contains `task_id`, optional `session_id`, `status`, `turn`,
`updated_at`, `last_activity_at`, and optional `last_error`. It is replaced via
`status.json.tmp` and rename.

- `updated_at` is the last status write. During the turn wait loop, a heartbeat
  rewrites it roughly every five seconds. In a paused state it is the state-entry
  time used for linger expiry.
- `last_activity_at` records observed progress as of the last status write.
  Heartbeats do not advance the underlying activity clock.
- `turn` starts at zero and increments before each prompt submission, including
  turns that later fail.
- `last_error` belongs to that snapshot. Consult `events.jsonl` for earlier errors.

MCP status responses merge that snapshot with metadata and compute:

| Field | Rule |
| --- | --- |
| `live` | PID probe says the stored process may still exist. Invalid PIDs and `ESRCH` mean dead. Other errors, including `EPERM`, count as live. |
| `terminal` | PID is dead, or status is `cancelled`/`exited`. A terminal member can take no more follow-ups. |
| `resumable` | PID is live and status is `ready`, `idle`, or `error`. |
| `stale` | Status is `running` and time since `last_activity_at` (fallback `updated_at`) exceeds `stall_secs`. Display only. |
| `linger_expires_at` | For live `ready`/`idle`/`error`, `updated_at + linger_secs`. |

Responses also expose `task_id`, `panel_id`, `name`, `model`, `workdir`, `out_dir`,
`pid`, and `spawned_at` when available. The supervisor probes stored PIDs
without checking process start times.

### Prompts, cancellation, and results

| File | Contract |
| --- | --- |
| `inbox/followup-N.txt` | UTF-8 prompt with a canonical positive integer `N`. The runner expects `1, 2, ...` and retains consumed files. |
| `CANCEL` | The supervisor writes an ISO timestamp to this file to request interruption and exit. |
| `result.md` | Assistant text under one `## Turn N` heading per captured turn. Empty captured turns get a placeholder. The runner saves text after the turn wait. |
| `events.jsonl` | Append-only JSON records, each with ISO timestamp `t` and event `kind`. |

### Audit event formats

The audit log records the events below. Optional fields may be absent when the
SDK leaves them out.

| `kind` | Additional fields / purpose |
| --- | --- |
| `host_started`, `host_closed` | Start includes `workdir` and `agent`. The runner logs close after attempting it, even if it throws. |
| `session_created` | `sessionID`, session `model`. |
| `prompt` | `turn`, `text` truncated to 4,000 characters. Full prompts remain in their input files. |
| `assistant` | `turn`, message `id`, `finish`, `tokens`, `cost`, `attempt` (total capture attempts minus one). Text is captured in `result.md`. |
| `idle` | `turn`, engine `outcome`. |
| `prior_turn_message` | `turn` of capture, `id`, `type`, and either assistant `finish`/`text` (up to 4,000 characters) or idle `outcome`. |
| `permission` | `turn`, engine `type`, and `sessionID`. An ask adds `id`, `action`, up to 20 `resources`, and up to 500 characters of `message`. A reply adds `id` and `reply`. A session permission update adds the `rules` count. |
| `permission_ask_denied` | `sessionID`, `action`, up to 20 `resources`: an evaluation that ended in `ask` was converted to deny by the runner's hook. |
| `permission_hook_failed` | `error` from registering the ask-deny hook. Session rules still apply. |
| `events_connected` | Event stream connected. |
| `events_ended`, `events_failed` | `turn` and, on failure, `error`. |
| `stalled` | `turn`, `quiet_ms`, event-stream state `events`, `pending_permissions`. |
| `prompt_error`, `wait_error`, `capture_error` | `turn`, `error` when available. |
| `settle_timeout` | `turn` and `attempts`. The runner used the last readable view after the retry limit. |
| `cancelled`, `linger_timeout` | Runner-observed cancellation or idle exit. |
| `fatal` | `error` and, for bootstrap failures, `phase: "bootstrap"`. |

## Runner lifecycle

The usual sequence is `booting -> ready -> running -> idle`. In `ready`,
the session has started and the first turn is still ahead. A follow-up can
return a member in `idle` or recoverable `error` to `running` in the same session.

Prompt rejection, wait failure, stall, failed engine outcome, or capture failure
can produce `error`. A still-live runner waits for another prompt until linger
expires. A bootstrap or fatal error exits the runner. Check `live` and
`resumable` to see what you can still send. Between turns the runner checks
its inbox every 500 ms. It looks for queued prompts before checking the
linger timer. With an empty inbox and expired timer, it writes `exited`.

`--out-dir` is required for direct runner invocation. Missing/unresolvable output
paths report on stderr and exit with code 2. Once an output path is resolved,
bootstrap errors attempt to persist `error` status and a fatal event, then exit
with code 1. SDK imports happen inside the caught runtime path. Normal cancellation
and linger expiry exit with code 0. Startup has no general timeout.

## Multi-process-safe follow-ups

`panel_send` and `panel_broadcast` share the same publication function:

1. Write the entire prompt to an exclusive `.followup-<uuid>.tmp` inside the inbox.
2. Scan canonical `followup-N.txt` names and choose the first missing positive
   number. Retained, irregular, or unrelated files can make the directory count differ.
3. Publish with `linkSync(temp, target)`, an atomic, no-replace hard link. On
   `EEXIST`, rescan and retry, up to 128 attempts.
4. Remove the temporary name in a `finally` block.

Hard links prevent a second supervisor from replacing an existing prompt. The
local filesystem must support them. A test checks complete publication and
collision handling. The server skips hidden temporary files when allocating
numbers. Leave consumed inbox files in place. The runner advances its in-memory
counter, and the next publication still depends on the existing numbers.

Sends require a live runner in a state other than `exited` or `cancelled`.
A runner can still exit after the liveness check. A queued reply means the
file was published. Check the next turn for delivery, and check each
member after a partial broadcast before retrying.

## Watchdog and event classification

After submitting a prompt, the runner waits for session completion and checks
roughly once a second for cancellation or `stall_secs` without progress. It
interrupts the session when the stall timer runs out. The default is 300
seconds. The runner begins checking the timer in the wait loop after SDK
startup and prompt submission.

Progress sources share one clock:

- Prompt submission starts the clock, and successful capture also marks activity.
- The event subscription tracks the main session and children announced by
  `session.created` with a tracked `parentID`. Events for tracked sessions count
  while a turn is active, including tool, text, and permission events.
- `server.connected` records connectivity only. `rpc.*`, events without a
  session ID, unrelated sessions, and SSE keepalives are not turn progress.
- Every fifth wait-loop tick, a bounded, non-blocking message-list probe checks
  for new IDs or larger JSON representations. The wait loop does not await it.
  One probe can hold the guard at a time. Its 15-second timeout releases the
  guard so another probe can start, even if the underlying SDK request is
  still in flight.
  Capture and interrupt calls use the same timeout helper.

The runner subscribes to the event stream once. If it fails or ends, the
runner logs it and relies on the message probe.
Permission evaluations cannot normally end in `ask`: the session ruleset
resolves every check and the evaluation hook denies any residual ask before a
request is created. If a request ever does pend (for example after a hook
registration failure), asks/replies are still tracked for diagnostics. A
stall writes `error` with `stalled: no events for Ns`, optionally naming pending
permission actions, and leaves the runner available for follow-ups.

Heartbeats leave the progress clock alone, so a model that takes a while to
send its first event may need a longer `stall_secs` window.

## Turn capture

When the wait completes normally, the runner reads newest-first message pages
of up to 200 rows, at most ten pages, stopping when it reaches the current prompt
ID or an already-consumed row. Each list call has a 15-second timeout. It deduplicates
IDs, reverses to chronological order, and scopes the turn after the prompt ID
returned by `sessions.prompt`. If that ID is unavailable or absent from the
fetched window, capture uses all unconsumed fetched rows. That can include
earlier output.

Capture attempts up to six reads with 700 ms between attempts. A settled turn
requires two equal fingerprints (message IDs and serialized lengths), an idle
marker, terminal assistant rows, and some assistant text for a successful outcome.
If retries expire after a readable view, the runner saves the last readable
view and logs `settle_timeout`. With no captured failure it sets `idle`, even
if the view contains partial text or an empty-output placeholder.

During capture, status remains `running`, but the wait loop's heartbeat, stall
checks, and cooperative cancellation checks are no longer running. Individual
list calls have their own timeouts, and capture has no overall deadline. Supervisor
cancellation can still escalate to `SIGTERM` during this phase.

The result gathers assistant `text` parts from all messages in a turn under
one heading. Assistant errors and failed idle outcomes go into `last_error`,
and the runner writes a placeholder if every capture read fails. It consumes
rows before a found prompt anchor and puts any leftover assistant and idle
events from those rows in the audit log. Rejected, stalled, wait-failed, and
cancelled turns can skip capture entirely, leaving gaps in the headings.

## Cancellation state machine

The supervisor writes `CANCEL`, then polls the known PID every 250 ms for up to
ten seconds. If it is still live after about 2.5 seconds, it sends `SIGTERM`
once to the runner's PID. Panel cancellation processes members one at a time.

The runner checks `CANCEL` between turns and during its wait loop. It attempts
`sessions.interrupt` with a ten-second timeout, writes `cancelled`, stops the
event watch, closes the host, and exits. Forced termination can cut that sequence short. Check PID liveness
along with the last saved status.

| Response field | Meaning |
| --- | --- |
| `process_stopped` | A known valid PID was observed stopped and the fresh task read is not live. |
| `cancellation_acknowledged` | Last runner snapshot says `cancelled`. |
| `cancelled` | Both of the above are true. |
| `status` | Last runner snapshot, which can still say `running` after a forced stop. |

The MCP result has `isError: true` if process stop cannot be confirmed. Forced
stop without acknowledgement reports `process_stopped: true` but `cancelled: false`.

## Cleanup eligibility

`panel_cleanup` defaults to `dry_run: true`, `older_than_days: 7`. Optional
`panel_id` narrows the scan. In a dry run, `deleted` lists the panels the server
would remove.

Cleanup skips manifests still marked `spawning`, panels with no discoverable
members, any live/non-terminal member, unknown ages, and panels newer than the
cutoff. Age uses each member's parseable `updated_at`, falling back to metadata
`spawned_at`. The youngest member determines panel eligibility. A zero-day cutoff
does not bypass missing timestamps or liveness checks.

Before deletion, the supervisor reads members again and rechecks PID liveness.
It removes the task directories and manifest. Member workdirs and OpenCode
sessions stay in place. Live runners stay ineligible until they stop.

## Safeguards and test coverage

| Concern | Implementation / coverage |
| --- | --- |
| Path traversal | The supervisor uses length-limited ASCII identifiers and checks containment and existing symlink components before task or manifest I/O. `contracts.test.ts` covers identifiers. |
| Interrupted spawning | Manifest-first IDs, atomic metadata writes, partial-spawn reporting, PID fallback. |
| Concurrent follow-ups | Exclusive staging and hard links that leave existing files in place. `contracts.test.ts` covers numbering and collisions. |
| Misleading cancellation | Separate process-stop and acknowledgement booleans, tested as pure outcomes. |
| Premature cleanup | Live/terminal/age checks, spawn-time fallback, unknown-age refusal, tested in `contracts.test.ts`. |
| Lost or mixed turn output | Chronological deduplication, anchoring when the prompt is found, bounded best-effort settle, single-section rendering, tested in `runner.test.ts`. |
| False liveness | Separate heartbeat and activity clocks, event filtering, permission diagnostics, and bounded probes. See `runner.test.ts`. |
| Silent startup failure | Bootstrap validation and persisted fatal status when the output directory is known, tested in `runner.test.ts`. |

The path checks run in user space and can race concurrent filesystem changes.
Use the live checks below for provider and process behavior.

## Verification

Run these from the repository directory. See [AGENTS.md](../AGENTS.md) for
repository conventions.

```sh
bun test
bunx tsc --noEmit
```

`contracts.test.ts` and `runner.test.ts` cover helpers plus isolated filesystem
behavior. Runner imports are guarded so tests do not start an engine or make
model calls.

- `bun check-structured.ts` starts the supervisor over stdio and calls
  `panel_list` against your local store. It prints the text and a summary
  of `structuredContent`.
- `bun test-mcp.ts` starts two live members, polls, reads results, sends a
  follow-up, cancels the second member, previews cleanup, and lists models.
  It uses fixed Bedrock model IDs, the `/tmp` workdir, and your real panel
  store. Check those settings and account access before running it. Model
  calls can cost money. The first member normally exits when its linger
  timer runs out.
- For a check through Codex, use the example prompt in the
  [Codex setup](configuration.md#codex).
