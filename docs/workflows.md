# Running a workflow

Suppose a reviewer has sent a draft back twice and you'd like someone
else to make the call on a third pass. Put the reviewer's choices and the
visit limit in a workflow file, and the server can hand the draft to the
right person even after you've closed the chat. A workflow can also pause
for your answer, wait until a deadline, or collect several workers' reports
before starting the next step.

For a first run, try the maintenance-window example in the
[ruleset guide](../example_skills/codex/opencode-workflow/references/rulesets.md).
It asks two questions, so you can watch a handoff and answer it from a
second chat without using a model. The same guide has a working review
loop and the fields each kind of step accepts.

To use the Codex skill, copy the whole
[opencode-workflow directory](../example_skills/codex/opencode-workflow/)
into `~/.agents/skills/` or your project's `.agents/skills/`. The
[Devin](../example_skills/devin/opencode-workflow/SKILL.md) and
[Muse](../example_skills/muse/opencode-workflow/SKILL.md) copies include
the ruleset guide in the skill itself.

## Tools

| Tool | Arguments | Reply |
| --- | --- | --- |
| `workflow_catalog` | `{ workdir }` | `{ rulesets: [{ name, path }] }` lists the saved definitions visible from that directory. |
| `workflow_validate` | `{ workdir, ruleset }` | `{ name, version, start, steps }` with step IDs in declaration order. |
| `workflow_start` | `{ workdir, ruleset, packet, stall_secs? }` | `{ workflow_id, name }` once the driver is launched. |
| `workflow_list` | `{ name?, status? }` | `{ workflows }` with run IDs, names, statuses, current step IDs when known, and update times, newest first. Filters match exactly. |
| `workflow_status` | `{ workflow_id, include_rules? }` | Current state, attempts, exhausted visit counts and their targets, pending question or deadline, and optionally the saved ruleset. |
| `workflow_result` | `{ workflow_id, attempt? }` | `{ workflow_id, status, attempt, result }` for a finished attempt. Defaults to the most recent finished one. |
| `workflow_answer` | `{ workflow_id, attempt, answer, outcome? }` | `{ workflow_id, attempt, accepted }`. Use the attempt number from the open input gate. |
| `workflow_control` | `{ workflow_id, action }` | `{ workflow_id, requested }` for `pause`, `resume`, or `cancel`. Read status for the result. |

`workdir` is an existing absolute directory. `ruleset` accepts a saved
file name without its extension or an inline JSON object. `packet` is the
original assignment. `stall_secs` defaults to 300 seconds without observed
progress during an agent turn. Human gates wait for an answer and timed
steps have their own deadline.

## Reading state

Keep the `workflow_id` from launch. When you come back, `workflow_status`
shows whether the driver is starting, running, waiting, or paused. If it
is waiting, look at `waiting.type`. An `input` gives you the assembled
question, the attempt number to answer, and any permitted choices. A
`wait` gives you an attempt number and the `until` timestamp when the driver
will move on. For a manual pause, look for `paused` in the status. The
`requested` field holds the latest control request and starts at `resume`.

If a reviewer gets the same draft twice, find both visits in `attempts`.
Each entry records the step, its visit count, a run-wide attempt number,
worker IDs, times when known, and the selected `outcome`, `next` or `error`.
Use the attempt number with `workflow_result` to read that particular pass.
When a visit limit sends work elsewhere, `exhausted` records the skipped
step and its destination. For parallel work, the task IDs follow the order
of `jobs`, so you can match each `panel_status` or `panel_result` to the
worker you asked.

A finished run shows `completed`, `failed`, or `cancelled`. If it shows
`interrupted`, read the error and recorded task IDs before using `resume`
to recover. The driver keeps the request, state, control records and
finished reports under `~/.opencodev2-mcp/workflows/<workflow_id>/`. Each
worker exits after its first turn and leaves its own task and panel records.
You can still read the saved workflow reports after `panel_cleanup` removes
the worker records.
