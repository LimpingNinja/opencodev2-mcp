# Writing a workflow ruleset

For a project workflow, save the rules in
`.opencode/workflows/<name>.json` under the workdir you'll give the server.
To make the same rules available across projects, use
`~/.config/opencode/workflows/` or `$XDG_CONFIG_HOME/opencode/workflows/`
if you've set it. When both directories contain the same name, the project
copy takes precedence. You can pass the name without `.json` or give the
tool the rules object directly.

## A first workflow

Suppose you're booking a maintenance window and want to leave a record of
who confirmed it. Save the following as `handoff.json` in the project's
workflow directory. Both steps take answers from you, so you can try the
whole run before setting up a model.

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

Call `workflow_start` with `{ "ruleset": "handoff", "workdir": "/absolute/path/to/project", "packet": "Schedule the index rebuild." }`.
When `workflow_status` shows the first question, send your answer with
`workflow_answer`, using the returned `workflow_id`, `waiting.attempt` and
your `answer` text. The second question includes that first answer, so you
can check the date before you confirm. Read the new `waiting.attempt` and
send the second answer with `outcome` set to `booked` or `unavailable`.
The former ends the run successfully and the latter records a failed run.

## Steps and transitions

Set `version` to `1`, give the ruleset a display `name` and write the
`steps` in the order you want to run them. Include at least one step. To
begin somewhere else, give the driver that step's ID in `start`. Use a
unique ID for each step. For IDs and outcome keys, use 1 to 80 ASCII
letters, digits, dots, hyphens or underscores, starting with a letter
or digit.

| Step type | Required fields besides `id` and `type` | Optional fields specific to this kind of step |
| --- | --- | --- |
| `agent` | `agent`, `prompt` | `workdir`, `include`, `routes` |
| `input` | `prompt` | `include`, `routes` |
| `wait` | `seconds`, a non-negative duration measured from entry to the step | None |
| `parallel` | Shared `prompt`, nonempty `jobs` array | `include`. Each job needs its own `id`, `agent`, and `prompt`, with an optional `workdir`. |

An agent is either `{ "profile": "team/reviewer" }`, with optional `name`
and `model` overrides, or an inline object with `name` and
`model: { providerID, id, variant? }`. Inline roles also accept `system`,
`description`, `permission_preset` (`readonly`, `editor`, or `full`), and
ordered `permissions` entries with `action`, `resource`, and `effect`
(`allow` or `deny`). The inline preset defaults to `editor`. A named
profile uses its OpenCode permissions and needs a model in the file or call.
Each agent visit gets a fresh single-turn session. Relative step and job
workdirs resolve against the run's workdir.

Every step can name a destination for success, failure, or an exhausted
visit count. A destination can be another step ID, `$done` to finish
successfully, or `$fail` to finish with a failure. Agent and input steps
can also choose a destination from a `routes` map.

| Field | When it applies |
| --- | --- |
| `next` | After success. Defaults to the following step, or `$done` at the end. |
| `routes` | For an agent verdict or human choice. Map each accepted key to its target. Use this in place of `next`. |
| `on_error` | When execution fails, an included result is missing, or an agent gives an invalid verdict. Defaults to `$fail`. |
| `max_visits` | Positive integer. Defaults to 1. Counts entries to this step across the whole run, including failed attempts. |
| `on_exhausted` | Where to go when re-entry would exceed `max_visits`. Defaults to `$fail`. No agent starts for that entry. |

When a step has routes, the worker gets the available keys at the end of
its prompt. If the keys are `approve` and `revise`, a reviewer who wants
another pass finishes the report with `OUTCOME: revise` on a line by
itself. The driver checks the last line and the spelling, including case.
A missing verdict, an unknown key, or a sentence after the verdict takes
the step to `on_error`. For a human choice, send the key in `outcome`.
If it doesn't match, the server leaves the question open for another answer.

## A bounded review loop

In this example the project has three saved agents, `writer`, `reader` and
`editor`. The reader can approve the entry or return it to the writer. If
the third draft still needs work, the editor receives the draft and the
last review and makes the final call.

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

## Passing work between steps

When the driver prepares a prompt for a worker or a question for you,
it includes the original assignment, the output from the last finished
step other than a timer, and the current step's prompt. To give a reviewer
the writer's most recent draft as well, use `include: ["draft"]`. If the
writer hasn't finished a visit yet, the driver follows `on_error` and
sends the error details to the next step. Later workers can also open
any files an earlier worker edited in the same checkout.

For parallel work, the driver starts all the jobs together and waits
until every worker has finished. You can read their replies in the order
you listed them in `jobs`, or use the task ID in the status record to
inspect one worker. If any job fails, the driver follows the group's
`on_error` route. Give writers separate prepared checkouts if their edits
overlap. To have someone decide what to do with the group's findings,
put an agent or input step after the group.

## Waiting and recovery

`workflow_answer` takes the run ID, the waiting attempt number, the answer
text, and an outcome for a gate with routes. Resending the same answer for
the same visit is safe. A different answer for an answered visit returns
an error. A future visit to the same step gets a new attempt number.

A manual pause takes effect between steps or during an input or timer wait.
An active agent or parallel group finishes its turn. While paused, a gate
can accept an answer and a timer can reach its deadline. The driver takes
the transition once resumed. Cancellation requests a stop for active
workers. Query status until the request is acknowledged.

Restarting the MCP client leaves the detached driver running. If the driver
itself stops, status reports `interrupted`. Send `resume` to pick up the
saved visit, reply, deadline, or assigned worker IDs. If a launch stopped
between assigning an ID and recording its PID, inspect the task and its
panel manifest. The driver reports that uncertainty without replaying the
assignment. `workflow_status` with `include_rules: true` returns the rules
snapshot used by the run, even after its source file changes.
