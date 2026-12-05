---
name: opencode-agent
description: Run one OpenCode v2 model from Codex, follow up on its task, or define a reusable OpenCode agent in a Markdown file.
---

# OpenCode agent

When the user asks for one OpenCode worker, look under the
`opencodev2-panel` MCP server for `spawn_agent` and call the qualified
identifier Codex shows there. Codex also has a native tool with the same
short name. For several OpenCode workers sharing a job, use `spawn_panel`.

## Start one worker

Pass one `agent` object, an absolute `workdir`, and a plain-text `packet`
with the job, relevant files, and what the user wants back.

| Source | Contents of `agent` |
| --- | --- |
| Saved | `{ "profile": "team/reviewer" }`. Optional `name` sets the task label and `model` overrides the file for this run. The profile must supply a model if you omit the override. |
| Inline | Required `name` and `model`. Optional `system`, `description`, `permission_preset`, and `permissions`. |

If the saved profile already pins the requested model, it is ready to run.
For an inline definition or model override, use `panel_models({})` to look
up shorthand and copy the requested ID or matching alias with its provider
into `{ providerID, id, variant? }`. Include `variant` only when you know
the runtime variant ID.

A name starts with a letter or digit and can contain up to 128 ASCII
letters, digits, underscores, hyphens and dots. A profile ID can join
several such names with `/`, so `team/reviewer.md` becomes `team/reviewer`
in a call and the default task name is `reviewer`. Both agent forms take
`linger_secs` and `stall_secs` at the top level of the call, in non-negative
seconds. They default to 3600 and 300 respectively.

### Define a saved agent

For a project role, write `.opencode/agents/<id>.md` in the project. For a
personal role shared across projects, use `~/.config/opencode/agents/<id>.md`.
OpenCode also reads the `agents` map in `opencode.jsonc`. Use the workdir
whose project settings the user wants.

For example, save this as `.opencode/agents/team/reviewer.md` after filling
in the chosen provider and model. The Markdown body is the system prompt.

```markdown
---
description: Reviews changes against the code and tests
mode: all
model: "<providerID>/<modelID>"
permissions:
  - { action: "*", resource: "*", effect: deny }
  - { action: read, resource: "*", effect: allow }
  - { action: glob, resource: "*", effect: allow }
  - { action: grep, resource: "*", effect: allow }
---

Trace each finding to the source and give the file and line. Mention any
part of the change that you could only check by running it.
```

Start it with a call like this.

```json
{
  "agent": { "profile": "team/reviewer" },
  "workdir": "/absolute/path/to/project",
  "packet": "Read src/queue.ts and its tests. Check whether retries can submit the same item twice."
}
```

Saved runs use OpenCode's effective profile permissions, including defaults
and project config. If the user wants a read-only role, start with a
catch-all deny and allow the three read actions as shown above. Native
`ask` rules become `deny` in order. A native model variant goes after
`#` in the file's model string.

### Use an inline agent

For a one-off run, use `agent: { name, model, permission_preset }` and add
the role in `system` if needed. Set `permission_preset` to `readonly` for
a review. The default `editor` also permits edits, shell, and web tools.
`full` starts by allowing every action. Custom `permissions` takes an
ordered array of `{ action, resource, effect }` with `allow` or `deny`.
These rules can widen a preset. In both forms the session applies the
baseline secret read/edit denies and the question deny last.

## Collect the reply

Check `isError` before reading `structuredContent` or the host's text view.
A successful launch returns `task_id`, `panel_id`, `name`, `pid`, `out_dir`
and `manifest_path`. Keep the direct `task_id` so you can find this worker
when the user has another question.

Poll `panel_status({ task_id })` until the first turn reaches `idle` with
`turn >= 1`, then read `## Turn 1` from `panel_result({ task_id })`. The
result keeps earlier turns too. If status is `error`, read `last_error`.
A missing profile or model can fail at turn 0, and a worker that has
already exited may still have a saved reply.

Before a follow-up, note the current turn and check `resumable`. Send the
text with `panel_send({ task_id, text })` and use its `queued` token to
identify the inbox entry. Wait for the new turn to finish before quoting
its reply. If the user asks to stop the worker, use `panel_cancel({ task_id })`.
