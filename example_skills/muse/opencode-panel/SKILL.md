---
name: opencode-panel
description: Start and supervise OpenCode v2 workers from Muse when the user asks for OpenCode, pinned OpenCode models, or a cross-provider panel.
---

# OpenCode Panel

Use `opencodev2-panel` to run OpenCode workers from Muse. It supports
named models, separate roles, and reconnecting after a host restart.
Use native Muse agents for Muse-only models, Workflow, or jobs that need
the host's worktree isolation or shared tools.

If the server is missing from the session, ask the user to connect it.
Use the full tool ID in Muse, for example
`mcp__opencodev2_panel.panel_models` or `mcp__opencodev2_panel.spawn_panel`.
If the tool is unknown, copy the exact identifier from the session
tool list before trying again.

## Tool arguments and replies

Use the exact tool identifier the host exposes. The short names in this
table identify the operations. Read machine fields from `structuredContent`
when available. Use the tool's text if the host only shows `content`.
Check `isError` first and keep any structured details included with an error.
Use IDs returned by the server.

| Tool | Arguments | Structured reply |
| --- | --- | --- |
| `panel_models` | `{}` | `{ models }`. Each row has `providerID`, `id`, and discovery metadata. |
| `spawn_panel` | `{ packet, workdir, members, linger_secs?, stall_secs? }` | `{ panel_id, manifest_path, spawned }`. Each `spawned` entry has `task_id`, `panel_id`, `name`, `pid`, and `out_dir`. |
| `panel_list` | `{}` or `{ panel_id }` | `{ tasks }`. An empty list is valid. |
| `panel_status` | `{ task_id }` | One task status object. |
| `panel_overview` | `{ panel_id }` | `{ panel_id, tasks }`. |
| `panel_result` | `{ task_id }` | One member result object. |
| `panel_results` | `{ panel_id }` | `{ panel_id, results }`. |
| `panel_send` | `{ task_id, text }` | `{ task_id, queued }`. |
| `panel_broadcast` | `{ panel_id, text }` | `{ panel_id, queued }`. Here `queued` is an array of `{ task_id, queued }`. |
| `panel_cancel` | `{ task_id }` | One cancellation result. |
| `panel_cancel_panel` | `{ panel_id }` | `{ panel_id, results }`. |
| `panel_cleanup` | `{ panel_id?, older_than_days?, dry_run? }` | `{ dry_run, deleted, skipped }`. Each skip gives `panel_id` and `reason`. |

Keep `panel_id` for the group and `task_id` for a member. Where the host
shows text only, use `panel_status` if you need a member's exact turn or
liveness. If the needed field is missing, report it as unknown.

## Set up the run

Collect the job, member count, roles, models, absolute workdir, and
limits. Before spawning, state the member choices, workdirs, presets,
and timers.

Use `panel_models` with `{}` to match requested models. Copy the live
`providerID` and `id` exactly for shorthand names. An exact requested ID
can also appear in that row's `aliases`. Keep that requested ID when
given. Ask if a model is unavailable or ambiguous. The server groups IDs
by provider and region-stripped ID. `variants` holds display names.
Use a known runtime variant ID for `model.variant` only when asked.
Try a live turn when you need to check whether the account can use a model
from the catalog. If discovery fails or returns no matches, report the tool
response and check provider setup before spawning.

Get confirmation before launching more than three members or using a
premium flagship model. If the user leaves models open, offer two or
three choices with named models and the expected time or cost trade-off.
For example, offer a single reviewer, a fast sweep across two providers,
or a three-member deep review. Leave out the `opencode/*` free tier for
embedded runs unless requested.
Use Muse's `request_user_input` with header `Models`, ID `panel-models`,
and `(Recommended)` on the first option. If the question tool is unavailable,
ask in chat and wait for the answer.

### Member settings

`spawn_panel` requires a shared `packet`, an absolute `workdir`, and a
nonempty `members` array. Use the project root for the shared `workdir`
unless the user gives another path. Both workdir fields expand
`{taskid}` (or `{task_id}`), `{panel_id}`, and `{name}`. Read-only members
can share a checkout. Prepare a separate checkout or worktree for each
concurrent writer. The server creates missing directories.

| Member field | Required | Value or default |
| --- | --- | --- |
| `name` | Yes | Unique within this panel. Use 1 to 128 ASCII letters, digits, dots, underscores, or hyphens. Start with a letter or digit. |
| `model` | Yes | `{ providerID, id, variant? }`. Send the exact IDs. Omit `variant` unless the user asks for a known runtime variant ID. |
| `system` | No | System prompt for the member's role and instructions. |
| `description` | No | Display label. The server supplies one by default. |
| `packet` | No | Replaces the shared packet in full. |
| `workdir` | No | Absolute path that replaces the shared workdir. |
| `permission_preset` | No | `readonly`, `editor` (server default), or `full`. Set it explicitly for each member. |
| `permissions` | No | Array of `{ action, resource, effect }` rules. `effect` is `allow` or `deny`. |

`linger_secs` and `stall_secs` are optional top-level numbers and apply to
every member in the call. Use finite, non-negative values. Linger defaults
to 3600 seconds after a turn. Use about 300 seconds for a one-off run.
Stall defaults to 300 seconds without observed progress during a turn.
Zero gives a zero-length window.

Put the provider and model IDs inside `model`. Leave discovery fields
such as `family`, `variants`, and `aliases` out of the spawn payload.
Here is a one-member review. Replace the project paths in `workdir` and
the packet's Context, then fill in both model IDs. On Windows you can
use absolute paths such as `C:/work/project`.

```json
{
  "workdir": "/absolute/path/to/project",
  "packet": "Goal:\nReview how the project is launched.\n\nContext:\n/absolute/path/to/project/README.md\n\nConstraints:\nRead files only. Cite what you saw.\n\nOutput format:\nFindings, then Verification limits.\n\nDone criteria:\nEvery finding cites a file and explains how to check it.",
  "linger_secs": 300,
  "stall_secs": 300,
  "members": [
    {
      "name": "reviewer",
      "model": { "providerID": "<providerID>", "id": "<id>" },
      "system": "Review the documented launch steps for correctness.",
      "permission_preset": "readonly"
    }
  ]
}
```

### Permissions

Choose a `permission_preset` for each member so the tool rules match
what you've asked for in the packet.

- `readonly` denies by default and allows `read`, `glob`, and `grep`. Use
  it for a file review.
- `editor` also allows `edit`, `shell`, `webfetch`, and `websearch`. It
  explicitly denies `external_directory` and `subagent`. Use it for
  authorized edits or command runs.
- `full` allows by default. The baseline read/edit rules and the final
  `question` deny still apply. Use a specific custom rule if the task
  only needs one permission beyond its preset.

```text
permission_preset -> custom permissions -> BASELINE_DENY -> question deny
```

Custom rules can narrow or widen the preset. OpenCode picks the last
matching rule, so the baseline and final question denies still win.
The runner applies the resolved rules at session creation after agent
and config rules. Children inherit the session policy. OpenCode still
loads `opencode.json(c)` and `.opencode/opencode.json(c)` from the
workdir and ancestors through the filesystem root. Those settings
can supply providers, plugins, and tools. The member's session rules
decide permission checks. Machine-level managed policy can deny more.

The spawn schema accepts only `allow` and `deny`. The headless runner
converts any remaining `ask` into an immediate deny and logs
`permission_ask_denied` in `events.jsonl`. A saved “always allow”
can resolve an ask before that hook. An explicit deny still wins.
Follow-ups carry prompt text, so changing permissions takes a new member.

The stock `readonly` and `editor` presets hide wholly denied tools, including
`todowrite`, `skill`, generated MCP actions such as `<server>_<tool>`, and
Code Mode `execute` and its tools. Allow the named action explicitly
if the job needs it. An example of a narrow custom grant is
`{ "action": "shell", "resource": "bun test", "effect": "allow" }`.
The `edit` action
includes writes and patches. For `shell`, `glob`, and `grep`, the resource
is the command, glob pattern, or search expression.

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
`.ENV` and `x.KEY` on case-insensitive APFS. The runner has no filesystem
sandbox.

### Packet

Fill in all five sections before calling `spawn_panel`. Keep the headings
and order in per-member overrides. Change Goal or Constraints for a member
with a different assignment. If an essential input is missing, ask one
focused question before spawning.

```text
Goal:
What the member should do.

Context:
Absolute paths to read first, one per line.

Constraints:
- For read-only work, set the member's permission_preset to readonly.
- Report only file contents, commands, and test results you actually checked.
- Add limits specific to the task.

Output format:
The exact headings or shape each member should return.

Done criteria:
Checks the member should meet before it finishes.
```

## Start and watch

Send one `spawn_panel` call for the group. Save its `panel_id`,
`manifest_path`, and each `spawned` entry. Report the members that started.
Once the spawn reply confirms process creation, check the panel's status.
If you get `isError`, look for the assigned IDs in the reply and the manifest.
Some members may already be running, so check their status before retrying.
Leave writes to the manifest to the server.

Poll `panel_overview` with that `panel_id` until each requested turn finishes
or the member fails, stops, or needs input. Poll about every 15 seconds for
the first two minutes, every 30 seconds through ten minutes, then once a
minute. At an hour, report members still pending and ask whether to keep
watching. Give updates after spawn, on status changes, and at one, five,
and ten minutes, then every five minutes if still busy. Include member
name, `task_id`, status, turn, liveness, whether it can resume, and expiry
when paused. Answer a status question from the latest poll and continue
watching.

Always check the returned `live`, `terminal`, `resumable`, and `stale` flags.
A task can be visible before it has a `status` or `turn`. The runner starts
at turn 0 and increments `turn` before submitting each prompt.

| Status or flag | How to read it |
| --- | --- |
| `booting`, `ready` | Startup or a created session. The first turn is still pending. |
| `running` | A turn is in progress. A reported `turn` by itself only tells you which turn started. |
| `idle` at or beyond the requested turn | Read the matching `## Turn N` section to check that the member returned the work. The first turn is `1`. |
| `error` | Read `last_error`. A live member with `resumable: true` can take another prompt. Ask if the user wants to follow up, stop, or leave it paused. |
| `terminal: true`, including a dead PID | The member can take no more prompts, even if its last snapshot says `running`. Check saved output for the requested turn before reporting it as unfinished. |
| `stale: true` | The supervisor has seen no recent progress. Note it once and keep polling for the runner's outcome. |

`linger_expires_at` can appear for live members in `ready`, `idle`, or
`error`. Check it along with `resumable` before sending another prompt.
Use `last_activity_at` for observed progress and `updated_at` for the last
status write when the fields are available.

If a native watcher is authorized and the run goes past ten minutes,
give the watcher the exact `panel_id`, poll schedule, and status fields
above. Muse watchers can inherit MCP tools.
If the watcher is unavailable, keep polling in the main chat. Use its
final statuses before collecting results.

## Collect the results

Fetch `panel_results` for the group. Each entry has `task_id`, `result`,
and optional `status` and `last_error`. Match entries to the status list
by `task_id`. The `result` string contains all captured `## Turn N` sections.
A failed turn can leave a gap in the headings. Find the exact section
for the turn you requested, even when a later section is present.
An empty string, placeholder, or missing turn section means there is
no usable saved reply for that turn. An `idle` status can come with a
partial capture. Check the reply against the packet's done criteria.

For a progress report when only some members have finished, say how
many are done and give a brief preliminary answer using verified
results. End with a pending line giving member, status, elapsed time,
and expiry if available. Group finishes within about 30 seconds and
keep watching.

Use the packet's output headings in the same order for the final answer.
Lead with the result. Check important claims against actual files,
commands, or tests, and put any uncertainty next to the claim affected.
Combine repeated findings. Explain disagreements in the section they
affect, with evidence and any open question. Give a per-member comparison
after the main answer when the user asks for it.

End with the relevant coverage and verification limits. Use the packet's
section for that when it has one. A short `Evidence and verification`
section works when the packet has no place for it. Then give a short
`Run details` section with `panel_id`, `manifest_path`, and each member's
name, model, final status, and `task_id`. Include `linger_expires_at` and
the available follow-up or stop tools when a member can still resume.

Preview old panel files with the seven-day default `panel_cleanup` dry
run. Put the candidate count in `Run details`.

## Return to a run

- Recover IDs with `panel_list`, then call `panel_overview` with the returned
  `panel_id`. For an unknown ID, check the manifest and list again. Report
  an unresolved ID as unknown.
- For a follow-up, check `resumable` and `linger_expires_at`, then record the
  current `turn` of each target. Call `panel_send` for one member or
  `panel_broadcast` for eligible members in the group. A `queued` token
  confirms publication. With no earlier prompts pending, turn `N + 1`
  is the turn to watch for. For example, if the member was idle at turn 2,
  read `## Turn 3` after the follow-up. If other prompts are queued, account
  for them before assigning a turn number. Check for already queued
  prompts before retrying a broadcast that only partly worked.
- When asked to stop, call `panel_cancel` or `panel_cancel_panel`.
  Report which members have `process_stopped: true`. That field indicates
  the PID stopped. `cancellation_acknowledged` records the runner's
  saved acknowledgement. `cancelled` requires both. Report any
  unconfirmed stop even when the call also returned results.
- Preview cleanup using `panel_cleanup` with `dry_run: true`. The default
  cutoff is seven days, and `deleted` lists candidates in a preview.
  Get explicit approval before using `dry_run: false`. Use the MCP tool
  to remove these server-owned files.
