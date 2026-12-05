---
name: opencode-workflow
description: Define, run, or inspect an OpenCode rules workflow from Codex when a job has ordered steps, conditional handoffs, bounded loops, parallel work, or a wait for input.
---

# OpenCode workflow

Use the workflow tools registered under `opencodev2-panel`, with the exact
identifiers Codex shows. A workflow lives on the server, so someone can
leave the chat during a review and come back to the same run when it needs
an answer.

## Write the rules

Look in `workflow_catalog({ workdir })` for a ruleset the user already keeps
with the project. When writing one, use their roles, branch labels, visit
limits and stopping conditions. A simple sequence needs only the steps in
order. For a review that can send work back, give each revisited step a
visit allowance and a destination for the work when that allowance runs
out. The [ruleset reference](references/rulesets.md) gives the accepted
fields, handoff rules and a complete review loop.

Save project rules in `.opencode/workflows/<name>.json`. Workers can use
a saved OpenCode profile or an inline definition with a name and a model
from `panel_models`. Prepare a separate checkout for each parallel writer.
Before the first run, call `workflow_validate({ workdir, ruleset })` to
check the structure and targets. The first worker that uses a profile or
model checks access to it. If the request was to write or validate a file,
return the file and validation result at that point.

## Run and supervise

1. Call `workflow_start({ workdir, ruleset, packet })` once. Use an absolute
   workdir, the saved workflow name or the inline JSON object, and the job
   the user wants done. Save the returned `workflow_id`. If the connection
   drops during start, use `workflow_list` to find the run before retrying.
2. Query `workflow_status({ workflow_id })`. The attempt number identifies
   this visit to a step. Each agent attempt records the worker task and
   panel IDs. Use `include_rules: true` for the exact rules saved at launch.
3. At `waiting.type: input`, show the user `waiting.prompt` and the available
   `choices`. When they answer, call `workflow_answer` with `workflow_id`,
   `attempt: waiting.attempt`, and their `answer`. Include the exact
   `outcome` key when choices are present. For a timed wait, read `waiting.until` to find
   out when the driver will continue.
4. Use `workflow_control({ workflow_id, action })` for `pause`, `resume`,
   or `cancel`. Check status for acknowledgement. Resume also recovers a run
   whose driver stopped. At `interrupted`, read `error` and the recorded
   task IDs before starting new work.
5. Read `workflow_result({ workflow_id, attempt })` for a finished step.
   Omit `attempt` for the latest finished result. Report the workflow status
   along with that result. An earlier attempt may have output while a later
   one is waiting or has failed.

Read `isError` before using `structuredContent`. For a text-only host,
these tools also return the fields as JSON text. After reconnecting, use
`workflow_list({})` or filter by `name` and `status`.
