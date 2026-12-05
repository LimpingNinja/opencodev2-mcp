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
| Saved | `{ "profile": "team/reviewer" }`. Give a `name` if you want a different task label. Include `model` if you want another model for this job or haven't named one in the file. |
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

Before running a saved reviewer, check the permissions you gave it and
any it inherits from the project or the OpenCode defaults. For a
read-only review, start with a catch-all deny and allow the three read
actions in the example. The worker converts each native `ask` to `deny`
in place. If you need a particular model variant, put its ID after `#`
in the profile's model string.

### Use an inline agent

For a one-off review, give the agent a `name` and `model`, choose
`readonly` for `permission_preset`, and write any instructions for the
reviewer in `system`. With the default `editor` preset, OpenCode also
allows edits, shell commands and web tools. With `full` it starts by
allowing every action.

You can allow or deny a particular action in `permissions` with an
ordered array of `{ action, resource, effect }` rules. Use `allow` or
`deny` for the effect. For both saved and inline agents, the worker adds
the baseline secret read and edit restrictions and the deny for `question`
at the end of the session rules.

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
