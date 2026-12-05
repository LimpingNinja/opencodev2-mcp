---
name: opencode-workflow
description: Define, run, or inspect an OpenCode rules workflow from Muse when a job has sequential steps, parallel joining jobs, outcome-based branches, bounded loops, timed waits, or a human input gate.
---

# OpenCode Workflow

Use a ruleset when the user wants the server to decide what to run next.
For example, a reviewer's verdict can send a draft back to its writer,
finish the job, or leave a question for the user. The detached driver
keeps track of visits, parallel workers and deadlines while the chat is
closed. Another client on the same machine can pick up the same run.

Use `opencode-agent` for one worker and `opencode-panel` for a group that
will take live follow-ups. For Claude-only models or work that needs Muse's shared tools or worktree isolation, use native Muse subagents.
Call the exact IDs Muse lists under `opencodev2-panel`, such as `mcp__opencodev2_panel.workflow_start`.
If the server is missing, ask the user to connect it and check `muse mcp get opencodev2-panel`.
Read workflow IDs, attempts, outcomes and model IDs from the rules or tool replies.

## Tool arguments and replies

Check `isError` first, keeping any details that came back with an error.
The short tool names in the table give the arguments and fields to read
from `structuredContent`. For a host that only displays `content`, use
the text reply. Use the workflow ID and attempt number the server returns
when you look up a visit or answer a question.

| Tool | Arguments | Structured reply |
| --- | --- | --- |
| `workflow_catalog` | `{ workdir }` | `{ rulesets }`. Each row has `name` and `path`. |
| `workflow_validate` | `{ workdir, ruleset }` | `{ name, version, start, steps }` with step IDs in declaration order. |
| `workflow_start` | `{ workdir, ruleset, packet, stall_secs? }` | `{ workflow_id, name }` once the driver is launched. |
| `workflow_list` | `{ name?, status? }` | `{ workflows }`, newest first. Filters match exactly. |
| `workflow_status` | `{ workflow_id, include_rules? }` | Full run state (see Reading state). With `include_rules: true`, also the saved `ruleset`. |
| `workflow_result` | `{ workflow_id, attempt? }` | `{ workflow_id, status, attempt, result }` for a finished attempt. Omit `attempt` for the most recent finished one. |
| `workflow_answer` | `{ workflow_id, attempt, answer, outcome? }` | `{ workflow_id, attempt, accepted }`. |
| `workflow_control` | `{ workflow_id, action }` | `{ workflow_id, requested }` for `pause`, `resume`, or `cancel`. Read status for the result. |

Give the absolute path to an existing directory in `workdir`. For
`ruleset`, use the saved name without `.json` or pass the version 1 rules
as an object. Write the assignment you want everyone to see in `packet`.
During an agent turn, the runner allows 300 seconds without progress by
default. You can change that with `stall_secs`. The driver waits for human
answers and timed steps separately.

## Ruleset guide

Save a reusable ruleset as `.opencode/workflows/<name>.json` under the
workdir you will pass to the server. A personal ruleset belongs in
`~/.config/opencode/workflows/`, or under
`$XDG_CONFIG_HOME/opencode/workflows/` when set. If both files have the same name, the server uses the project copy. List what a workdir can see with
`mcp__opencodev2_panel.workflow_catalog` before choosing a name. The file
name without `.json` must use 1 to 128 ASCII letters, digits, dots,
underscores, or hyphens and start with a letter or digit.

### Shape

Give the ruleset a nonempty `name`, set `version` to `1` and list at least
one step in `steps`. The driver starts at the top of the list unless you
give it another step ID in `start`. Give each step a unique ID. For IDs
and outcome keys, use 1 to 80 ASCII letters, digits, dots, hyphens or
underscores, beginning with a letter or digit. The server rejects fields
outside the ones listed here.

| Step type | Required fields besides `id` and `type` | Optional fields specific to this type |
| --- | --- | --- |
| `agent` | `agent`, `prompt` | `workdir`, `include`, `routes` |
| `input` | `prompt` | `include`, `routes` |
| `wait` | `seconds`, a finite non-negative duration | None. The deadline starts when the step is entered. |
| `parallel` | Shared `prompt`, nonempty `jobs` array | `include`. Each job needs its own `id`, `agent`, and `prompt`, with an optional `workdir`. Job IDs are unique within the step. |

An agent is either `{ "profile": "team/reviewer" }`, with optional `name`
and `model` overrides, or an inline object with `name` and
`model: { providerID, id, variant? }`. Inline roles also accept `system`,
`description`, `permission_preset` (`readonly`, `editor`, or `full`), and
ordered `permissions` entries with `action`, `resource`, and `effect`
(`allow` or `deny`). The inline preset defaults to `editor`. A named
profile uses its OpenCode permissions and needs a model in the file or in
the call. Copy the IDs from `panel_models` and set
`variant` only for a known runtime variant ID. Each agent visit gets a
fresh single-turn session, and each workflow worker exits after its
first turn. Relative step and job workdirs resolve against the run's
workdir. Give concurrent writers separate prepared checkouts if their
changes overlap.

### Transitions

A transition can lead to another step ID, to `$done` for successful
completion, or to `$fail` for failure. If you supply `start` or
`include`, use declared step IDs there. Each step can set `next`,
`on_error`, `max_visits` and `on_exhausted`. An agent or input step
can choose its next destination with `routes`.

| Field | When it applies |
| --- | --- |
| `next` | After success. Defaults to the following step, or `$done` at the end. |
| `routes` | For an agent verdict or human choice. Map each accepted key to its target. A routed step uses this map in place of `next`. |
| `on_error` | When execution fails, an included result is missing, or an agent gives an invalid verdict. Defaults to `$fail`. |
| `max_visits` | Positive integer. Defaults to 1. Counts entries to this step across the whole run, including failed attempts. |
| `on_exhausted` | Where to go when re-entry would exceed `max_visits`. Defaults to `$fail`. No worker starts for that entry. A chain of exhausted redirects cannot cycle. |

A routed agent receives the allowed keys at the end of its prompt.
For example, a reviewer asking for another draft writes its report and
finishes with `OUTCOME: revise` on a line by itself. The key must match
the ruleset exactly, including case. If the last line is missing or names
an unknown key, the attempt fails and the driver takes `on_error`. For
human input, send the choice explicitly in `outcome`. An unknown choice
leaves the question open.

### Passing work between steps

Each agent or input receives the original packet, the latest finished
non-timer step's output, any requested earlier results, and its own prompt.
Use `include: ["step-id"]` to bring in the latest finished visit to a
particular step. If it has no finished visit, the driver takes `on_error`.
After a failure the next step receives the saved error details. A timer
preserves the previous report, and files a worker edits remain in its
workdir for the next worker using that checkout.

A parallel step starts its jobs together and waits for all of them. The
joined report follows the order of the `jobs` array, so the reader can
match each job ID to its output. If any job fails, the step follows
`on_error` with the failure details and the successful siblings' reports.
For a verdict on the group, put an agent or input step after it.

### A first workflow

Try booking a maintenance window before you set up a model. Save the
following as `handoff.json` in the project's workflow directory.

```json
{
  "version": 1,
  "name": "Maintenance handoff",
  "steps": [
    { "id": "window", "type": "input", "prompt": "Which maintenance window was agreed?" },
    { "id": "confirm", "type": "input", "prompt": "Is the window booked?",
      "routes": { "booked": "$done", "unavailable": "$fail" } }
  ]
}
```

Start `handoff` with an assignment such as “Schedule the index rebuild.”
When `workflow_status` shows the first question, answer with the agreed
window and its `waiting.attempt` number. You'll see that date again when
the driver asks whether you've booked it. Send the new `waiting.attempt`,
your answer text, and either `booked` or `unavailable` in `outcome`.

### A bounded review loop

Suppose the project has three saved agents, `writer`, `reader` and
`editor`. The reader can send a draft back to the writer twice. If the
third draft still needs work, the editor reads the draft and the last
review and makes the final call.

```json
{
  "version": 1,
  "name": "Manual review",
  "steps": [
    { "id": "draft", "type": "agent", "agent": { "profile": "writer" },
      "prompt": "Write or revise the manual entry. Return the text and explain any change.",
      "max_visits": 3, "on_exhausted": "decision" },
    { "id": "review", "type": "agent", "agent": { "profile": "reader" },
      "prompt": "Check the instructions against the program. Choose approve if they work. If you find a problem, describe the correction and choose revise.",
      "max_visits": 3, "routes": { "approve": "$done", "revise": "draft" } },
    { "id": "decision", "type": "agent", "agent": { "profile": "editor" },
      "include": ["draft"], "prompt": "Resolve the open review comment and return the final entry." }
  ]
}
```

Both `draft` and `review` get three visits, counting failed attempts.
If the third review asks for another draft, the driver goes straight to
`decision` and the editor receives the draft and the last review.

### Authoring procedure

Begin with `workflow_catalog({ workdir })` to see which rules the project
already has. Keep the user's role names, branch labels, budgets and stopping
conditions. For a simple sequence, list the steps in the order you want them to run. For a loop,
set `max_visits` on each step you can revisit and give the team a destination
for unfinished work in `on_exhausted`.

Save a reusable definition in `.opencode/workflows/<name>.json`, or pass
the rules inline for a one-off job. Call `workflow_validate({ workdir, ruleset })`
before the first run and return its `name`, `start` and ordered step IDs.
Validation checks the structure, unique IDs, targets, `include` references
and cycles in exhausted redirects. Each worker checks its profile and model
access when it starts. If the user asked for a definition or validation,
the file and the validation result complete that request.

## Run and supervise

For each requested run, make one `mcp__opencodev2_panel.workflow_start` call with the
absolute `workdir`, saved ruleset name or inline rules, and the user's
`packet`. Keep the returned `workflow_id` with the ruleset name. If the
connection drops during launch, check `workflow_list` before sending
another start request, since the driver may already be working.

Poll `mcp__opencodev2_panel.workflow_status` with that ID about every 15 seconds for the
first two minutes, every 30 seconds through ten minutes, then once a
minute. Report at launch, when the step or status changes, and at one,
five and ten minutes, then every five minutes while work continues.
Include the current step, latest attempt number, active task IDs and any
pending question or deadline. If the job is still open at an hour, tell
the user where it stands and ask whether to keep watching.

When the run reaches `completed`, `failed`, `cancelled` or `interrupted`,
collect the results and report the status you found. If you reconnect
partway through, the detached driver has kept its own place. Find the run
again and continue from the saved state.

## Human gates and timed waits

When `waiting.type` is `input`, show the user `waiting.prompt` and any
`waiting.choices` as returned. Once they answer, call
`mcp__opencodev2_panel.workflow_answer` with `workflow_id`, `attempt: waiting.attempt` and
their `answer` text. Include `outcome` only when there are routes, copying
the selected key exactly. A later visit to the same question has its own
attempt number.

If a connection drops after you answer, you can send the same answer and
outcome for that attempt again. A different answer to an answered attempt
returns an error, and an invalid choice or attempt number leaves the
current question open. A paused driver can accept an answer and will take
the transition when resumed.

For `waiting.type: wait`, report `waiting.until` and keep polling. The
deadline starts when the driver enters the step and remains the same after
a pause or reconnect.

## Control

Call `mcp__opencodev2_panel.workflow_control` with `pause`, `resume` or `cancel`, then check
`workflow_status` for acknowledgement. The `requested` field starts at
`resume` and carries the latest request.

A pause takes effect between steps or while the driver waits for an answer
or a timer. An active worker or parallel group finishes its turn first.
Use `resume` to continue from a pause or to restart a stopped driver.
Cancellation asks the active workers to stop. Follow the status until the
driver records `cancelled` or tells you which stop it couldn't confirm.
Once requested, cancellation takes precedence over pause and resume.
Finished runs (`completed`, `failed` or `cancelled`) accept no more controls.

## Reading state

While the driver is `starting` or `running`, follow its current step in
`workflow_status`. At `waiting`, read `waiting.type`. An `input` carries
an attempt number, the assembled prompt and any choices, while a `wait`
has an attempt number and an `until` timestamp. A manual pause shows as
`paused`. A finished run shows `completed`, `failed` or `cancelled`, and
a run whose driver stopped can show `interrupted`.

In `attempts`, `visit` counts visits to one step and `number` identifies
an attempt across the whole run. Use `number` with `workflow_result` and
`workflow_answer`. Each entry records its step, worker task and panel IDs,
start and finish times when known, and the selected `outcome`, `next` or
`error`. When a visit limit diverts work, `exhausted` records the skipped
step, destination and attempt count at that point. For a parallel step
the worker IDs follow the order of `jobs`, so you can read one worker's
report with `panel_status` and `panel_result`.

Read a finished step with `mcp__opencodev2_panel.workflow_result`. Omit
`attempt` for the most recent finished attempt. An earlier attempt may
have output while a later one is waiting or has failed, so name the
attempt you are quoting. Report the workflow status along with that
result. A failed attempt's saved result holds its error details.

## Recovery after disconnect

1. Find the run with `mcp__opencodev2_panel.workflow_list`. Call it with
   `{}` to see every run, or filter by exact `name` or `status`. Results
   are newest first and carry the current step when known.
2. Read `workflow_status({ workflow_id })`. Add `include_rules: true`
   for the exact rules saved at launch. The run keeps its own snapshot,
   so editing the source file afterwards never changes a live or saved
   run.
3. At `interrupted`, read `error` and the recorded task IDs before
   starting new work, then send `workflow_control` with `resume`. The
   driver picks up the saved visit, reply, deadline, or assigned worker
   IDs. If a launch stopped between assigning an ID and recording its
   PID, inspect the task and its panel manifest before doing further work.
   The driver leaves an uncertain launch interrupted so the same assignment
   cannot start twice on recovery.
4. At `waiting`, answer the open gate as above. At `running`, resume
   polling. At a final status, collect results.

The files under `~/.opencodev2-mcp/workflows/<workflow_id>/` hold the
run request, state snapshot, per-attempt results, answers, and control
records. Workers keep their usual task and panel records under
`~/.opencodev2-mcp/`, and each workflow worker exits after its first
turn, leaving that turn's status and output available to the driver.
After `panel_cleanup` removes old panel and task records, the saved
workflow reports remain in the workflow directory.

## Report the outcome

Give the user the run's status and, for a finished run, the result and
number of the attempt that settled the job. Use `attempts` to explain
which branches the driver took, including any `exhausted` redirect or
`on_error` handoff. If two workers disagree, put their evidence beside the
open question and say what you were able to verify in the files or tests.

Under `Run details`, include the `workflow_id`, ruleset name, final status,
current or last step, and the attempt numbers you quoted. Give the task
ID for any worker the user may want to revisit. If work is pending, tell
them which question needs an answer or which control can resume or cancel
the run.

## Check the connection

For a read-only check, call `workflow_catalog` with an absolute
`workdir` and report the saved rulesets, then `workflow_list` with `{}`
and report the runs. An empty list is valid. To check the driver without
a model, validate and start the `handoff` example above in a scratch
workdir, answer both gates from `workflow_status`, and confirm the run
reaches `completed`. To check inference, use a one-step `agent` ruleset
with a known expected reply and confirm that exact reply with
`workflow_result` at attempt 1.
