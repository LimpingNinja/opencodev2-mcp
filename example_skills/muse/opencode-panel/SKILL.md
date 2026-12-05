---
name: opencode-panel
description: Start and supervise OpenCode v2 workers from Muse when the user asks for OpenCode, pinned OpenCode models, or a cross-provider panel.
---

# OpenCode Panel

When the user wants several OpenCode workers on the same job, choose a
model for each reviewer and write what you want each one to look at.
Start them together with `spawn_panel` and save the panel ID so you can
look up all their replies if someone else picks up the review later.

Muse shows qualified tool IDs such as `mcp__opencodev2_panel.spawn_panel`.
If a call is unknown, check its spelling in the session tool list and
ask the user to connect the server if it is missing. Native Muse agents
handle Muse-only models, Workflow, and jobs that need Muse's shared tools
or worktree isolation.

## Tool arguments and replies

The table uses short names for the tools. Check `isError` before reading
`structuredContent`, and keep any IDs or partial results that came back
with an error. If the host only shows `content`, use the text reply and
the qualified tool names in the session's tool list.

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

Before starting the panel, tell the user which members will run, which
model and role each will have, where each will work, and what permissions
and timers you plan to use. Look up shorthand names in `panel_models({})`.
Each row groups the provider's regional aliases, so preserve an exact ID
the user gave you if it appears in `aliases`. Otherwise take the matching
`providerID` and `id` from the row. The `variants` list holds display
names. Set `model.variant` only for a known runtime variant the user asked for.

If the catalog lookup fails, report what the server returned and check
the provider setup. Ask about a missing or ambiguous model before launching
the panel. A small first turn checks whether the account can use the model.

Confirm before launching more than three members or choosing a premium
model. When the model choice is open, give the user two or three named
options with the expected time or cost for this job. In Muse, use `request_user_input` with header `Models`, ID `panel-models` and `(Recommended)` on the first option. If the question tool is unavailable, ask in chat and wait for the answer.

### Member settings

Write the common assignment in `packet` and put at least one worker in
`members`. For `workdir`, use the absolute path to the project root unless
the user gives another directory. Read-only reviewers can share this
checkout. If several workers will write files at once, prepare a checkout
or worktree for each one. The supervisor creates missing directories and
leaves it to you to put the project files there.

In either the shared or the member's `workdir`, you can use `{taskid}`
(or `{task_id}`), `{panel_id}` and `{name}`. The supervisor fills these
in after it assigns the IDs.

| Member field | Required | Value or default |
| --- | --- | --- |
| `name` | Yes | Unique within this panel. Use 1 to 128 ASCII letters, digits, dots, underscores, or hyphens. Start with a letter or digit. |
| `model` | Yes | `{ providerID, id, variant? }`. Send the exact IDs. Omit `variant` unless the user asks for a known runtime variant ID. |
| `system` | No | Write the instructions you want this worker to follow throughout the session. |
| `description` | No | Display label. The server supplies one by default. |
| `packet` | No | To give this worker a separate assignment, write the whole assignment here. |
| `workdir` | No | Full path to the checkout you want this worker to use. |
| `permission_preset` | No | `readonly`, `editor` (server default), or `full`. Set it explicitly for each member. |
| `permissions` | No | Array of `{ action, resource, effect }` rules. `effect` is `allow` or `deny`. |

At the top of the call you can set two timers for the whole panel. After
each turn the workers normally wait up to 3600 seconds for a follow-up.
Set `linger_secs` to about 300 for a one-off review, or to 0 to let workers
exit as soon as their inbox is empty after a turn. During a turn the runner allows
300 seconds without observed progress, including the wait for the first
event. Adjust `stall_secs` for a slower model. Both timers accept finite,
non-negative numbers, and zero means no time to wait.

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

You can allow or deny individual actions in `permissions`. When the
runner opens a session, it adds the member's rules after the agent and
configuration rules. OpenCode uses the last matching rule, including the
baseline file restrictions and the final deny for `question`, and applies
the same policy to child sessions.

OpenCode also looks for `opencode.json(c)` and `.opencode/opencode.json(c)`
in the workdir and its parents up to the filesystem root. You can define
providers, plugins and tools there. OpenCode checks the member's session
rules when a worker tries to use a tool, and a machine administrator can
impose further restrictions through managed policy.

The spawn schema accepts only `allow` and `deny`. The headless runner
converts any remaining `ask` into an immediate deny and logs
`permission_ask_denied` in `events.jsonl`. If someone saved an “always allow” decision during interactive use,
OpenCode may already have answered the request before the hook runs.
OpenCode still enforces an explicit deny.
Follow-ups carry prompt text, so changing permissions takes a new member.

With the standard `readonly` and `editor` presets, OpenCode hides tools
it denies on every resource, including `todowrite`, `skill`, generated MCP actions such as
`<server>_<tool>`, and Code Mode's `execute` and its tools. If the worker
only needs to run the tests, you can grant that command with
`{ "action": "shell", "resource": "bun test", "effect": "allow" }`.
For `shell` the resource is the command, for `glob` the pattern, and for
`grep` the search expression. The `edit` action covers writes and patches.

For files inside the active Location or its non-root Git worktree, rules
match the path relative to the workdir. A worker in `/work/repo/pkg`
reading `/work/repo/src/main.ts` therefore checks `../src/main.ts`.
Outside both boundaries, `external_directory` applies and file resources
are absolute. Patterns match the entire resource, with `*` matching even
slashes and `?` matching one character. The matcher has no character classes.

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

Call `spawn_panel` once for the group, then keep `panel_id`, `manifest_path`
and the returned `spawned` entries so you can tell the user which members
started. If `isError` is set, read the assigned IDs in the reply and
manifest and check who is running before you retry. The supervisor writes
the manifest as it goes.

Poll `panel_overview` with the panel ID about every 15 seconds for the
first two minutes, every 30 seconds through ten minutes, then once a minute.
Give the user an update at launch, when a member changes status, and at
one, five and ten minutes, then every five minutes while work continues.
For each pending member include its name, `task_id`, status, turn, liveness
and whether it can resume, along with its expiry if paused. If the user
asks how it's going, check the latest status and continue watching. At an
hour, report any pending work and ask whether to keep watching.

A task can appear before it has a `status` or `turn`. Turn 0 means the
worker has yet to submit a prompt. Since the runner increments `turn` at
submission, check `live`, `terminal`, `resumable` and `stale` along with
the saved output to see how the requested turn finished.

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

Fetch `panel_results` for the group and match each `task_id` to its entry
in the status list. Along with optional `status` and `last_error`, each
entry has a `result` string containing the saved `## Turn N` sections.
Look for the heading for the turn you asked for, even when a later turn is
already on disk. A failed turn can leave a gap, and `idle` can follow a
partial capture. If all you find is an empty string or a placeholder, say
which worker and turn still lack a usable reply.

If some members finish early, check their claims against the files, commands
or tests in the packet before sharing a preliminary answer. Give the number
finished and, for each pending member, its name, status, elapsed time and
expiry if available. Group replies that arrive within about 30 seconds of
one another and keep watching for the rest.

For the final answer, use the packet's headings in order. A finding shared
by two reviewers needs one explanation, while a disagreement belongs beside
the file, test or other evidence that would settle it. Include a per-member
comparison when the user asks for one. Put anything the workers couldn't
verify in the packet's verification section, or under `Evidence and verification`
if it has none.

Under `Run details`, give the `panel_id`, `manifest_path` and each member's
name, model, final status and `task_id`. If a member can still take a
question, include `linger_expires_at` and its follow-up or stop tools.

Preview old panel files with the seven-day `panel_cleanup` dry run and
include the candidate count in `Run details`.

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
