# Configuration and host usage

[README](../README.md) | [Tool reference](tools.md) | [Internals](internals.md)

The first thing to check on a new installation is whether the MCP can see
the same account you use at the OpenCode prompt. Once a worker can answer a
question, you can give it a project directory and a role of its own.

## Credentials

Workers and model discovery look for saved OpenCode accounts in the same
database, at `$HOME/.local/share/opencode/opencode.db`. If a provider you
use from the terminal is missing in your chat, run `opencode debug paths db`
and compare the path it prints with the one the MCP gets from `HOME`.
The files under `~/.opencodev2-mcp/` hold the MCP's own runs.

For a saved login, run `opencode auth login` and check the account with
`opencode auth list`, then start the MCP under that user with the same
`HOME`. If your provider takes its key from the environment, set it in
the MCP host's environment settings, where model discovery and the workers
can inherit it. For Bedrock, that includes the AWS profile and credentials
you normally use. [OpenCode accounts](https://opencode.ai/v2/docs/cli/providers)
and [provider setup](https://opencode.ai/v2/docs/providers) cover the provider side.

Once the model appears in `panel_models`, try a short question with a known
answer. The catalog includes models that a particular account may be unable
to run, so keep the provider ID, model ID and error from that first turn if
you need to look into a failure. If you are comparing two installations,
look for `sdk_version` in the worker's `host_started` event in `events.jsonl`
to see which copy of the SDK handled that run.

## MCP host registration

To run the server over stdio, point your host at
`bun /absolute/path/to/opencodev2-mcp/index.ts`. If the host can't find Bun,
give it the absolute executable path. The supervisor will use that same
executable when it starts a child process.

### Codex

After `bun install`, register the server under the name the example skill
expects.

```sh
codex mcp add opencodev2-panel -- bun /absolute/path/to/opencodev2-mcp/index.ts
codex mcp get opencodev2-panel
```

If you're on Windows and Codex doesn't inherit `HOME`, pass your profile path
to this server. Run the following in PowerShell from the repository directory
and adjust the Bun path if you installed it elsewhere.

```powershell
$bunExe = Join-Path $env:USERPROFILE '.bun/bin/bun.exe'
$panelEntry = (Resolve-Path -LiteralPath 'index.ts').Path
codex mcp add opencodev2-panel --env "HOME=$env:USERPROFILE" -- $bunExe $panelEntry
```

Copy the skill directories you use into `~/.agents/skills/` for personal use
or into a project's `.agents/skills/` for that project. There are examples for
[single agents](../example_skills/codex/opencode-agent/),
[panels](../example_skills/codex/opencode-panel/), and
[workflow rules](../example_skills/codex/opencode-workflow/). Copy each whole
directory so its references and `agents/openai.yaml` stay with `SKILL.md`.
Codex uses the YAML file for the skill label, example prompt, and MCP
dependency. See the [Codex skills guide](https://developers.openai.com/codex/skills)
and [MCP setup guide](https://developers.openai.com/codex/mcp).

Open a fresh Codex chat and try this prompt.

```text
Use $opencode-panel to check the MCP connection with panel_list. Keep it read-only.
```

Start by looking for a `tasks` array in the tool reply. It can be empty if
there's nothing in the panel store yet. After that, try `panel_models` to
see the catalog, or give one member a simple prompt with a known answer
and look for that answer in its first saved turn.

### OpenCode v2

Add the entry under [`mcp.servers`](https://opencode.ai/v2/docs/mcp-servers) in
`opencode.json` or `opencode.jsonc`.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "opencodev2-panel": {
        "type": "local",
        "command": ["bun", "/absolute/path/to/opencodev2-mcp/index.ts"]
      }
    }
  }
}
```

Merge the entry into your existing configuration and restart the host. The
[README](../README.md#quickstart) also shows the `mcpServers` form used by
other clients.

## Model selection

Call `panel_models` with `{}` and copy the `providerID` and `id` for the model
you want. The supervisor keeps the list for 60 seconds and refreshes it in
a short-lived OpenCode host running in this repository's directory.

If you use regional model IDs, look in `aliases` for the spelling you use
with your provider. The catalog groups IDs after stripping `global.`,
`us-gov.`, `us.`, `eu.`, `au.`, `jp.`, `in.`, `apac.`, or `ca.`.
Within a group it prefers a `global.*` ID, followed by an unprefixed ID,
a `us.*` ID, and finally another region. OpenCode supplies `family` for
display, and `variants` lists distinct display names with an ID as the
fallback. When you set `model.variant`, use the provider's runtime variant
ID, which the worker passes on as supplied.

## Single agents

For an agent you use regularly, save a Markdown file in
`.opencode/agents/` in your project, or in `~/.config/opencode/agents/`
to use it across projects. OpenCode discovers project definitions starting
at the run's workdir and walking up its parent directories. You can also use
an `agents` entry in `opencode.jsonc`. The runner asks OpenCode for the
resolved profile, including the settings it merged from those locations.

Here's a read-only reviewer. Save it as `.opencode/agents/team/reviewer.md`
and replace the model placeholders with IDs from `panel_models`.

```markdown
---
description: Checks a change against the surrounding code and tests
mode: all
model: "<providerID>/<modelID>"
permissions:
  - { action: "*", resource: "*", effect: deny }
  - { action: read, resource: "*", effect: allow }
  - { action: glob, resource: "*", effect: allow }
  - { action: grep, resource: "*", effect: allow }
---

Trace each reported problem to the line that causes it. Include a small
example when it helps someone reproduce the problem.
```

Call `spawn_agent` from your MCP host with the file's OpenCode ID.

```json
{
  "agent": { "profile": "team/reviewer" },
  "workdir": "/absolute/path/to/project",
  "packet": "Read the retry code in src/queue.ts and check the tests for duplicate submissions."
}
```

Use the file's path under `agents/` as its profile ID, dropping the `.md`
extension. Each component follows the member-name rules. If you'd like a
different task label, pass `name` alongside `profile`. The worker needs a
model in either the file or the call, and the call takes precedence. In a
profile, write `provider/model#variant`. In an MCP call, use
`{ "providerID": "...", "id": "...", "variant": "..." }` and leave out
`variant` when you're using the default.

The saved agent brings its system prompt, step limit and effective OpenCode
permissions into the session. Check the profile before using it for a
read-only review, since OpenCode's defaults may allow more than you intended.
The worker converts each `ask` rule to `deny` in place, then appends the
secret read/edit rules and the question deny. The session and its children
use the resulting permissions.

For a one-off assignment, put the definition in the call instead.

```json
{
  "agent": {
    "name": "queue-review",
    "model": { "providerID": "<providerID>", "id": "<modelID>" },
    "permission_preset": "readonly",
    "system": "Trace the code path for each finding."
  },
  "workdir": "/absolute/path/to/project",
  "packet": "Check whether cancelling an item can leave it on the retry queue."
}
```

An inline agent takes the same role and permission fields as a panel member.
For either kind of single run, put the workdir, packet, and optional
`linger_secs` and `stall_secs` in the call. The supervisor supplies the IDs,
manifest, follow-up inbox, and turn results. It keeps its own task files
under `~/.opencodev2-mcp/`.

OpenCode also supports display settings, agent modes, and request settings
in a saved definition. In V2 the old `agent` map is `agents`, `prompt` is
`system`, and `maxSteps` is `steps`. See the [OpenCode agent reference](https://opencode.ai/docs/agents/)
and [V1 migration notes](https://opencode.ai/docs/migrate-v1/#agents-and-modes).

## Spawning members

Replace the placeholders in this `spawn_panel` example.

```json
{
  "workdir": "/absolute/path/to/project",
  "packet": "Read src/ and tests/ and review the code for correctness. For each finding, give the file and a concrete failure case. Finish with anything you could not verify.",
  "members": [
    {
      "name": "reviewer",
      "model": { "providerID": "<providerID from panel_models>", "id": "<id from panel_models>" },
      "permission_preset": "readonly",
      "system": "Review for correctness. Check each finding against the source."
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `packet` | Required shared initial prompt. |
| `workdir` | Required default working directory. Use an absolute path. |
| `linger_secs` | Seconds to wait between turns. Defaults to `3600`. |
| `stall_secs` | Seconds without observed progress during the turn wait. Defaults to `300`. |
| `members[].name` | 1 to 128 ASCII letters, digits, dots, underscores, or hyphens. Start with a letter or digit. |
| `members[].model` | Required `{ providerID, id, variant? }`. |
| `members[].system` | Optional system prompt for the role. |
| `members[].description` | Optional agent description. The server generates one by default. |
| `members[].packet` | Optional prompt that replaces the shared packet. |
| `members[].workdir` | Optional directory that replaces the default workdir. |
| `members[].permission_preset` | `readonly`, `editor` (default), or `full`. See [Permissions](#permissions). |
| `members[].permissions` | Optional `{ action, resource, effect }` rules after the preset. Use `allow` or `deny`. The baseline and question denies still come last. |

Use finite, non-negative timers. Both timers apply to every member in the call.
Zero gives a zero-length window. The spawn schema accepts negative values,
which the runner rejects during bootstrap. Check `panel_overview` after spawn
to see whether each launched process made it through startup.

A packet is plain prompt text, so write it with the goal, exact paths, limits,
what you'd like back, and a way to tell when the job is done. You can send it
to one member or a whole panel. The [example skills](../README.md#examples-and-further-reading)
show how each host fills in a packet before spawning.

### Working directories

Both shared and per-member workdirs expand `{taskid}` (or `{task_id}`),
`{panel_id}`, and `{name}` once IDs are assigned.

```text
/absolute/scratch/panels/{panel_id}/{taskid}
```

Use absolute paths. The server leaves `~` and unknown placeholders as written.
For a relative path, the supervisor creates the directory relative to its own
current directory and the runner resolves it from the repository directory.

The server creates missing directories, so have the project files ready if
you're using a new path. Read-only members can share a checkout, while each
concurrent writer needs a prepared checkout or worktree of its own. Use the
permission rules to limit what the OpenCode tools can do.

## Permissions

### Rule ordering and config discovery

The supervisor writes the rules in this order.

```text
permission_preset -> custom permissions -> BASELINE_DENY -> question deny
```

The last matching rule wins. The runner sends the resolved rules to
`sessions.create`, after all agent and config rules, and child sessions inherit
them. The runner also mirrors the rules on the agent for listing tools and
subagents.

OpenCode loads global and managed config as well as `opencode.json(c)` and
`.opencode/opencode.json(c)` in the workdir and its ancestors up to the
filesystem root. That includes directories above the Git root. Those files
can supply providers, models, MCP servers, agents, skills, and plugins. Their
permission rules come before the session's catch-all and later rules, so the
member's session rules decide the check. Machine-level managed policy can still
deny more.

### Standard sets and headless behavior

- `readonly` starts with a catch-all deny, then allows `read`, `glob`, and
  `grep`.
- `editor` starts with a catch-all deny, then allows `read`, `glob`, `grep`,
  `edit`, `shell`, `webfetch`, and `websearch`. It explicitly denies
  `external_directory` and `subagent`.
- `full` starts with a catch-all allow and still applies the baseline file
  rules and the `question` deny.

Use custom `allow` or `deny` rules to adjust a preset. If a check reaches
`ask`, the headless runner's `permission.evaluate` hook turns it into a deny
and logs `permission_ask_denied` in `events.jsonl`. A saved “always allow”
reply from interactive use can resolve the ask before the hook runs, with
explicit denies still taking precedence.

Other action names include `todowrite`, `skill`, generated MCP actions such
as `<server>_<tool>`, and Code Mode's `execute`. With the standard
`readonly` and `editor` presets, OpenCode hides tools denied for every
resource, including tools only reachable through `execute`. Custom rules
can grant specific tools as needed.

### File resources and boundaries

For `read` and `edit`, the resource is relative to the member's workdir
inside the active Location or its non-root Git worktree. From
`/work/repo/pkg`, a read of `/work/repo/src/main.ts` checks
`../src/main.ts`. `external_directory` applies outside both the Location
and the worktree. File resources there use absolute paths.

A rule's `resource` depends on the action. For `shell` it is the command
text, for `glob` the requested pattern, and for `grep` the search
expression. The `edit` action covers writes and patches as well as edits.
Patterns match the whole resource, with `?` matching one character and
`*` matching any number, including slashes. For example, `src/*.ts` also
matches `src/queue/retry.ts`. Matching is case-sensitive even on a
case-insensitive macOS volume, and the matcher doesn't support character
classes.

### Exact baseline globs and limits

`BASELINE_DENY` denies `read` and `edit` for these `SECRET_GLOBS` from
[contracts.ts](../contracts.ts).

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

Keep secrets out of workdirs. The globs cover accidental reads and edits,
including names such as `.env.example` and `src/id_rsa_parser.ts`. They can
miss names such as `.ENV` or `x.KEY` on case-insensitive APFS. The runner has
no filesystem sandbox. An allowed shell, trusted plugins, `grep` output,
and a symlink inside the repository can all expose files beyond those checks.

For example, this member policy allows only TypeScript reads under `src/`,
subject to the baseline denies.

```json
[
  { "action": "*", "resource": "*", "effect": "deny" },
  { "action": "read", "resource": "src/*.ts", "effect": "allow" }
]
```

Add the actions and resources the job calls for. Use `"*"` for a resource
when the grant is meant to match every resource for that action.

To diagnose a denied ask, check `last_error` and look for
`permission_ask_denied` in the task's `events.jsonl`. A member keeps its
permission rules across follow-ups. If the rules need to change, spawn a new
member with the corrected rules.

## Follow-ups and recovery

Keep `panel_id`, `manifest_path`, and each member's `task_id` and `out_dir`
handy if you plan to come back to a run. If you lose the IDs, try `panel_list`
and `panel_overview`. Use the server's manifest after a partial spawn to see
which IDs were assigned and which members have known PIDs before deciding
what to retry or cancel.

If `resumable` is true, you can send another prompt. `panel_send` can also
queue behind a running turn, and the runner reads its inbox in order. Keep
the current `turn` so you can check for a later turn in the saved results.
`panel_broadcast` queues separately for each eligible member, so after a
partial failure check which prompts went through before retrying. A retry
can queue a second copy.

Both `panel_result` and `panel_results` include earlier turns. If a member
is still working, you may see an empty reply or just the text it saved on
previous turns.

See [internals](internals.md) for the file formats, cancellation fields, and
cleanup rules.
