# Configuration and host usage

[README](../README.md) | [Tool reference](tools.md) | [Internals](internals.md)

When you start a panel, this server gives each runner its settings and leaves
model execution and permission checks to OpenCode. If you're writing an MCP
client, the schemas in [index.ts](../index.ts) give the accepted arguments.

## Credentials

Both [runner.ts](../runner.ts) and [models-list.ts](../models-list.ts) open this
database.

```text
$HOME/.local/share/opencode/opencode.db
```

Both entrypoints use that fixed path, with panel files kept separately under
`~/.opencodev2-mcp/`. If a saved account seems to be missing, compare the path
above with the one printed by `opencode debug paths db`.

- For stored accounts, run `opencode auth login` and check them with
  `opencode auth list`. Run the MCP server as the same user, with the same
  `HOME`. See the [OpenCode account guide](https://opencode.ai/v2/docs/cli/providers).
- For environment credentials, set provider variables through your MCP host's
  environment settings. The supervisor passes its environment to discovery and
  the runners.
- For cloud authentication such as an AWS profile for Bedrock, make the profile
  and its credentials available to the server process. See the
  [OpenCode provider guide](https://opencode.ai/v2/docs/providers).

If you're using a subscription or OAuth login, the model catalog can include
entries your account can't run. Try one small job with the model you picked
and check the status and result. If it fails, keep the original model ID in
the error report.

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

Copy the whole [opencode-panel skill](../example_skills/codex/opencode-panel/)
directory into `~/.agents/skills/` for personal use or into a project's
`.agents/skills/` for that project. Keep its `agents/openai.yaml` file with
`SKILL.md`. Codex uses it for the skill label, example prompt, and MCP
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

Call `panel_models` with no arguments. Copy `providerID` and `id` into each
member's `model`. The supervisor caches the list for 60 seconds. Discovery
runs in a short-lived embedded host in this repository's directory.

The list groups rows by provider and model ID after stripping recognized
region prefixes. The prefixes are `global.`, `us-gov.`, `us.`, `eu.`,
`au.`, `jp.`, `in.`, `apac.`, and `ca.`. The preferred ID is `global.*`,
then an unprefixed ID, then `us.*`, then another region. Look in `aliases`
for the original IDs. OpenCode supplies `family` as display metadata.

The `variants` array contains distinct display names and falls back to IDs
when a name is missing. Set `model.variant` only when you know the runtime
variant ID. The server passes it through to OpenCode. The first model turn
is where access is checked.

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

The `edit` action covers edits, writes, and patches. For `shell`, the
resource is the command text. For `glob`, it is the requested pattern. For
`grep`, it is the search expression. Wildcards match the whole resource.
`*` includes `/`, so `src/*.ts` also matches nested files. `?` matches one
character. Character classes are unsupported. Matches are case-sensitive
on macOS even on a case-insensitive APFS volume.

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
