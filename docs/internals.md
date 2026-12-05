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

If you close the chat in the middle of a turn, the worker carries on in its
own Bun process. The supervisor starts it with the same Bun executable
(`process.execPath`) and environment, sets `detached: true`, ignores its
stdio and calls `unref()`. When you reconnect, the supervisor finds the
worker and its saved replies in the task directory. You can still read
those replies after the worker exits, though a new assignment then needs
a new worker.

For an inline member, the worker registers a hidden OpenCode agent named
`<name>--<task_id>`, which lets two panels use the same display name.
It opens a session in the requested workdir with the pinned model and
resolved permissions, and mirrors the rules on the agent. For a saved
profile, the worker looks up the agent in that workdir and opens the
session under its existing ID. If you supplied a model in the call, the
worker uses it in place of the one saved in the profile. If either the
agent or its model is missing, you can read the startup error in
`last_error`. For both kinds of worker, the permission hook denies any
request that would need an answer from you.

Workers and model discovery embed the SDK directly, so they can reach a
provider without opening a local HTTP listener. Each reports the version
from the installed `@opencode/sdk/package.json`. They share OpenCode's
account database at `$HOME/.local/share/opencode/opencode.db`, while the
supervisor keeps its own records in the directories below.

## On-disk layout

Workflows have a detached driver and a separate directory under
`~/.opencodev2-mcp/workflows/`. See [workflow state and recovery](workflows.md#reading-state).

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

For a named run, `agent.json` holds `name`, `profile`, and an optional model
override. The manifest and metadata record the profile ID. The runner writes
the selected model to its status after lookup.

A manifest member records `task_id`, `panel_id`, `name`, `out_dir`, requested `model` if supplied,
expanded `workdir`, `spawn_state`, and `pid` when known. Manifest state is
`spawning`, `complete`, or `partial`. Each member's spawn state is `pending`,
`starting`, `started`, or `failed`. The manifest reaches `complete` when
spawning finishes, and you can use the runner status to check model turns.
Per-member packet overrides are in `packet.md`.

Before the supervisor starts the first worker, it writes a manifest with
IDs for the whole panel. For each member it creates a new task directory,
writes the metadata, prepares the inbox and workdir, writes the inputs,
and launches the process. It updates the manifest around each launch. If
any of those steps fail, the supervisor returns the panel ID, manifest
path and any members it already started. An error before it writes the
initial manifest may have only a message.

The supervisor writes updates to exclusive temporary files with UUIDs in
their names and renames each into place. If a worker's PID made it into
the manifest before the supervisor could update `meta.json`, it can still
use the PID from the manifest. After a crash you may find `status: spawning`.
Compare that manifest with `panel_list` when you need to account for every
member, since the supervisor lists only tasks that have a directory.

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
| `host_started`, `host_closed` | Start includes `workdir`, `agent`, and the installed `sdk_version`. The runner logs close after attempting it, even if it throws. |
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

A new runner goes through `booting -> ready -> running -> idle`. Once it
reaches `ready` it has an OpenCode session, and `running` means it has
started a turn. A new prompt takes an idle worker back to `running` in the
same session. It can also recover from an `error` this way if `live` and
`resumable` are true.

If a prompt is rejected, a wait stalls or fails, the engine reports a
failed turn, or output capture fails, look for `error` in the snapshot.
A live worker checks its inbox every 500 ms between turns, picking up a
queued prompt before checking the linger timer. With an empty inbox and
an expired timer, it records `exited`. A fatal startup error ends the process.

If you're running the worker directly, give it `--out-dir`. With a missing
or unresolvable output path it reports the error on stderr and exits with
code 2. Once it has an output path, it can record a startup failure as
`error` with a fatal event before exiting with code 1. This also covers
SDK import failures. Normal cancellation and linger expiry exit with code
0, and startup has no general timeout.

## Multi-process-safe follow-ups

`panel_send` and `panel_broadcast` share the same publication function:

1. Write the entire prompt to an exclusive `.followup-<uuid>.tmp` inside the inbox.
2. Scan canonical `followup-N.txt` names and choose the first missing positive
   number. Retained, irregular, or unrelated files can make the directory count differ.
3. Publish with `linkSync(temp, target)`, an atomic, no-replace hard link. On
   `EEXIST`, rescan and retry, up to 128 attempts.
4. Remove the temporary name in a `finally` block.

The hard link publishes the whole prompt at once and leaves any prompt
already at that number in place. Use a local filesystem that supports hard
links and leave the consumed files in the inbox. The publisher skips
hidden temporary names when looking for a free number, and the reader
keeps its place with an in-memory counter.

A send can succeed as long as the PID is live and the status is neither
`exited` nor `cancelled`. The worker can exit between that check and its
next turn, so look for the reply under the next turn heading before
assuming it read the prompt. If a broadcast stops partway through, check
which members already have a prompt before you retry.

## Watchdog and event classification

After the SDK starts and accepts a prompt, the runner checks roughly once
a second for completion, cancellation, or a stall. The default stall
window is 300 seconds, including the time the model spends thinking before
its first event. If a particular model regularly takes longer, set
`stall_secs` when you start its worker.

Submitting a prompt starts the activity clock, and capturing a reply marks
progress as well. During a turn, the event subscription follows the main
session and children announced by `session.created` with a tracked
`parentID`. Tool calls, text, and permission events from those sessions
advance the same clock. Connection events such as `server.connected`,
`rpc.*` messages, SSE keepalives, events without a session ID and events
from unrelated sessions leave the clock alone.

Every fifth tick a separate message-list probe checks for new IDs or
larger serialized messages. Only one probe holds the guard at a time, and
the wait loop can still check for a stall while it runs. A 15-second
timeout releases the guard even if the underlying SDK call is still in
flight. The subscription is opened once. If it ends or fails, the runner
records what happened and continues with the probe. Heartbeat writes keep
the status timestamp current between checks.

The session rules and the permission hook normally resolve a request
before anyone needs to answer it. If an approval remains pending, for
example after a hook registration failure, the runner tracks the request
and any reply. At the stall deadline it interrupts the session, writes
`error` with `stalled: no events for Ns` and includes pending permission
actions if known. A live worker can then take a follow-up. Capture and
interrupt calls also have their own timeouts.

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

The unit tests exercise the shared helpers, filesystem operations and
workflow driver. One test starts an in-memory SDK host to check the version
it reports. You can run the suite without a provider account. To check the
parts that depend on the MCP connection or a live model, use the following
scripts.

- `bun check-structured.ts` starts the supervisor over stdio and calls
  `panel_list` against your local store. It prints the text and a summary
  of `structuredContent`.
- `bun test-agent.ts <providerID> <modelID>` checks a project Markdown
  agent, a follow-up in the same session, and an inline run. It uses a
  temporary project and checks the reply from each turn.
- `bun test-workflow.ts <providerID> <modelID>` starts a saved workflow,
  reconnects the client, restarts the test driver at an input gate, and
  checks that the second model receives the first model's report and the
  answer supplied at the gate.
- `bun test-mcp.ts` starts two live members, polls, reads results, sends a
  follow-up, cancels the second member, previews cleanup, and lists models.
  It uses fixed Bedrock model IDs, the `/tmp` workdir, and your real panel
  store. Check those settings and account access before running it. Model
  calls can cost money. The first member normally exits when its linger
  timer runs out.
- For a check through Codex, use the example prompt in the
  [Codex setup](configuration.md#codex).
