import { z } from "zod";
import { isValidMemberName, PERMISSION_PRESET_NAMES } from "./contracts.ts";

const MemberName = z.string().refine(isValidMemberName, "Use 1-128 ASCII letters/digits, dots, underscores or hyphens; start with a letter/digit");
const ModelRef = z.strictObject({
  id: z.string().describe("Model ID, e.g. global.anthropic.claude-sonnet-5-5"),
  providerID: z.string().describe("Provider ID, e.g. amazon-bedrock"),
  variant: z.string().optional().describe("Model variant, e.g. default / high / max"),
});

const Member = z.strictObject({
  name: MemberName.describe("Agent/task name, e.g. de-astra (single path-safe identifier)"),
  system: z.string().optional().describe("System prompt for this member"),
  description: z.string().optional(),
  model: ModelRef.describe("Model to pin this member to"),
  packet: z.string().optional().describe("Per-member prompt override; falls back to shared packet"),
  workdir: z.string().optional().describe("Override working directory; supports {taskid}, {panel_id}, {name}"),
  permissions: z
    .array(z.object({ action: z.string(), resource: z.string(), effect: z.enum(["allow", "deny"]) }))
    .optional()
    .describe("Extra allow/deny rules appended after the preset (may widen it); ask is rejected. File resources within the Location/project git worktree are workdir-relative globs; external files use absolute resources. Baseline secret read/edit and question denies are appended last and still win. The resolved ruleset is enforced at session level: discovered config permission rules cannot override it, and any residual permission ask is denied headless instead of hanging."),
  permission_preset: z
    .enum(PERMISSION_PRESET_NAMES)
    .optional()
    .describe("Named base ruleset (default 'editor': read/glob/grep/edit/shell/web allowed; external_directory outside the Location/project git worktree, subagent and question denied). 'readonly' = read/glob/grep; 'full' = broad access except secret read/edit and question denies. The resolved ruleset is enforced at session level and inherited by child sessions: discovered config and child-agent rules cannot override it, and permission asks are denied headless instead of hanging. The baseline is an accidental read/edit guardrail, NOT a secrets boundary: grep, shell, case variants and symlinks can bypass it. Keep secrets out of workdirs."),
});

const ProfileID = z.string().min(1).max(512).refine(
  (id) => id.split("/").every(isValidMemberName),
  "Use an OpenCode agent ID, e.g. reviewer or team/reviewer",
);
const Profile = z.strictObject({
  profile: ProfileID.describe("OpenCode agent ID resolved in workdir, e.g. team/reviewer"),
  name: MemberName.optional().describe("Task label, defaults to the last component of the profile ID"),
  model: ModelRef.optional().describe("Explicit model override for this run. Required if the profile has no model."),
});
const InlineAgent = Member.omit({ packet: true, workdir: true });

export const SingleAgent = z.union([Profile, InlineAgent]);
export type Agent = z.infer<typeof SingleAgent>;

export function namedMember(agent: Agent) {
  return "profile" in agent ? { ...agent, name: agent.name ?? agent.profile.split("/").at(-1)! } : agent;
}
export { ModelRef, Member, Profile };
