/**
 * The opencodev2-panel MCP server supervises the workers.
 *
 * Spawns detached `bun runner.ts` processes; all state lives on disk under
 * TASKS_ROOT so this server is restartable and crash-safe.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import {
  cancellationOutcome, computeResumable, computeTerminal, dedupeModels, expandWorkdir,
  isValidMemberName, isValidTaskId, isValidPanelId, nextFollowupNumber, panelCleanupReason,
  resolvePermissions,
} from "./contracts.ts";
import { Member, ModelRef, Profile, SingleAgent, namedMember } from "./agent-schema.ts";
import { confinedPath, pidAlive, writeAtomicJSON } from "./state-files.ts";
import { registerWorkflowTools } from "./workflow-tools.ts";
import { driveWorkflow, type Workers } from "./workflow-engine.ts";
import { WorkflowStore } from "./workflow-store.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNNER = join(HERE, "runner.ts");
const MODELS = join(HERE, "models-list.ts");
// process.execPath is the bun binary itself under `bun index.ts`; using it
// means spawned runners don't depend on PATH containing homebrew etc.
const BUN = process.execPath;
const TASKS_ROOT = join(homedir(), ".opencodev2-mcp", "tasks");
const PANELS_ROOT = join(homedir(), ".opencodev2-mcp", "panels");
mkdirSync(TASKS_ROOT, { recursive: true });
mkdirSync(PANELS_ROOT, { recursive: true });


function panelManifestPath(panel_id: string) {
  if (!isValidPanelId(panel_id)) throw new Error("invalid panel_id");
  return confinedPath(PANELS_ROOT, `${panel_id}.json`);
}

function writePanelManifest(manifest: Record<string, unknown>) {
  const path = panelManifestPath(String(manifest.panel_id));
  const tmp = confinedPath(PANELS_ROOT, `.manifest-${randomUUID()}.tmp`);
  writeAtomicJSON(path, tmp, manifest);
}


const log = (...a: unknown[]) => console.error("[opencodev2]", ...a);

const TaskId = z.string().refine(isValidTaskId, "Invalid task_id: expected a single ocv2- identifier");
const PanelId = z.string().refine(isValidPanelId, "Invalid panel_id: expected a single panel- identifier");


const ModelInfo = z
  .object({
    id: z.string(),
    providerID: z.string(),
    name: z.string().optional(),
    family: z.string().optional(),
    variants: z.array(z.string()).optional().describe("Distinct display names collapsed into this family"),
    aliases: z.array(z.string()).optional().describe("All raw ids collapsed into this family"),
  })
  .passthrough();

const TaskInfo = z
  .object({
    task_id: z.string(),
    panel_id: z.string().optional(),
    name: z.string().optional(),
    model: ModelRef.passthrough().optional(),
    profile: z.string().optional(),
    workdir: z.string().optional(),
    out_dir: z.string(),
    pid: z.number().optional(),
    live: z.boolean(),
    stale: z.boolean(),
    terminal: z.boolean(),
    resumable: z.boolean(),
    linger_expires_at: z.string().optional(),
    session_id: z.string().optional(),
    status: z.string().optional(),
    turn: z.number().optional(),
    updated_at: z.string().optional(),
    last_activity_at: z.string().optional(),
    spawned_at: z.string().optional().describe("Supervisor spawn time; cleanup fallback when runner activity is unavailable"),
    last_error: z.string().optional(),
  })
  .passthrough();

// Human-readable text renderings for tool results (content[] is what the host
// displays; structuredContent is the machine channel).
const shortTime = (iso?: string) => (iso ? iso.replace("T", " ").replace(/\.\d+Z$/, "Z") : "?");

function taskLine(t: any): string {
  return `- \`${t.task_id}\` **${t.name ?? "?"}** on \`${t.model?.id ?? "?"}\` (${t.status ?? "?"}${t.turn ? `, turn ${t.turn}` : ""}) · pid ${t.pid}${t.live ? "" : " (dead)"}${t.stale ? " · **stale**" : ""}`;
}

function taskDir(id: string) {
  return taskPath(id);
}

function taskPath(id: string, ...parts: string[]) {
  if (!isValidTaskId(id)) throw new Error("invalid task_id");
  return confinedPath(TASKS_ROOT, id, ...parts);
}

function writeTaskMeta(id: string, meta: Record<string, unknown>) {
  writeAtomicJSON(taskPath(id, "meta.json"), taskPath(id, `.meta-${randomUUID()}.tmp`), meta);
}

function taskIds() {
  return readdirSync(TASKS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isValidTaskId(d.name)).map((d) => d.name);
}

function readJSON(p: string): any {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return undefined;
  }
}


function readTask(id: string) {
  const dir = taskDir(id);
  if (!existsSync(dir)) return undefined;
  const meta = readJSON(taskPath(id, "meta.json")) ?? {};
  const status = readJSON(taskPath(id, "status.json")) ?? {};
  const panel_id = typeof meta.panel_id === "string" && isValidPanelId(meta.panel_id) ? meta.panel_id : undefined;
  // Partial spawn may have persisted the pid in the manifest but not meta.json.
  const manifest = !meta.pid && panel_id ? readJSON(panelManifestPath(panel_id)) : undefined;
  const pid = meta.pid ?? (Array.isArray(manifest?.members) ? manifest.members.find((m: any) => m.task_id === id)?.pid : undefined);
  const live = pidAlive(pid);
  const running = status.status === "running";
  const stallMs = (meta.stall_secs ?? 300) * 1000;
  // S3: runner owns stall outcome; stale here is display-only, keyed to its heartbeat.
  const lastBeat = status.last_activity_at ?? status.updated_at;
  const stale = running && lastBeat ? Date.now() - Date.parse(lastBeat) > stallMs : false;
  const terminal = computeTerminal(status.status, live);
  const resumable = computeResumable(status.status, live);
  const linger_expires_at =
    live && (status.status === "idle" || status.status === "error" || status.status === "ready") && status.updated_at
      ? new Date(Date.parse(status.updated_at) + (meta.linger_secs ?? 3600) * 1000).toISOString()
      : undefined;
  return {
    ...status,
    task_id: id,
    panel_id,
    name: meta.name,
    model: status.model ?? meta.model,
    profile: meta.profile,
    workdir: meta.workdir,
    out_dir: dir,
    pid,
    live,
    stale,
    terminal,
    resumable,
    linger_expires_at,
    spawned_at: meta.spawned_at,
  };
}

function readPanel(panel_id: string) {
  if (!isValidPanelId(panel_id)) throw new Error("invalid panel_id");
  return taskIds().map(readTask).filter((t: any) => t && t.panel_id === panel_id);
}

/** Resolve task_id xor panel_id to a task list, or an error string. */
function resolveTargets(task_id?: string, panel_id?: string): { tasks: any[] } | { error: string } {
  if (!!task_id === !!panel_id) return { error: "provide exactly one of task_id or panel_id" };
  if (task_id) {
    const t = readTask(task_id);
    return t ? { tasks: [t] } : { error: `unknown task_id: ${task_id}` };
  }
  const tasks = readPanel(panel_id!);
  return tasks.length ? { tasks } : { error: `unknown panel_id: ${panel_id}` };
}

async function spawnRunner(dir: string, workdir: string, linger: number, stall: number, once: boolean): Promise<number> {
  const child = spawn(
    BUN,
    [RUNNER, "--out-dir", dir, "--workdir", workdir, "--linger", String(linger), "--stall", String(stall), ...(once ? ["--once"] : [])],
    { detached: true, stdio: "ignore", windowsHide: true, cwd: HERE, env: process.env },
  );
  return new Promise((resolvePid, reject) => {
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolvePid(child.pid!);
    });
  });
}

/** Fully write a hidden temp, then publish a complete prompt without overwriting. */
function publishFollowup(task_id: string, text: string): string {
  const tmpName = `.followup-${randomUUID()}.tmp`;
  const tmp = taskPath(task_id, "inbox", tmpName);
  try {
    writeFileSync(tmp, text, { flag: "wx" });
    // linkSync is atomic/no-replace on Bun/macOS (covered by a local fs regression).
    // Never fall back to rename, which could overwrite another supervisor's prompt.
    for (let attempt = 0; attempt < 128; attempt++) {
      const n = nextFollowupNumber(readdirSync(taskPath(task_id, "inbox")));
      const target = taskPath(task_id, "inbox", `followup-${n}.txt`);
      try {
        linkSync(tmp, target);
        return `followup-${n}`;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw new Error("follow-up publication contention: retry the send");
  } finally {
    rmSync(tmp, { force: true });
  }
}

const server = new McpServer({ name: "opencodev2-panel", version: "0.1.0" });

const Spawned = z.object({
  task_id: z.string(), panel_id: z.string(), name: z.string(), pid: z.number(), out_dir: z.string(),
});

type LaunchMember = z.infer<typeof Member> | (z.infer<typeof Profile> & { name: string; packet?: string; workdir?: string });

const runArguments = {
  packet: z.string().describe("Initial prompt text"),
  workdir: z.string().describe("Working directory for the run"),
  linger_secs: z.number().optional().describe("Idle seconds a member stays alive for follow-ups (default 3600)"),
  stall_secs: z.number().optional().describe("Seconds without observed activity before a turn stalls (default 300)"),
};

async function launchMembers(
  members: LaunchMember[], packet: string, workdir: string, linger_secs?: number, stall_secs?: number,
  workflowAssignment?: Parameters<Workers["launch"]>[3],
) {
  const linger = linger_secs ?? 3600;
  const stall = stall_secs ?? 300;
  // Validate again at the runtime boundary before minting paths or starting anyone.
  for (const m of members) if (!isValidMemberName(m.name)) throw new Error("invalid member name");
  const panel_id = `panel-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const spawned: z.infer<typeof Spawned>[] = [];
  const planned = members.map((m) => {
    // Inline policies can be resolved here. The SDK loads named profiles in the runner's workdir.
    const profile = "profile" in m ? m.profile : undefined;
    const agentSpec = "profile" in m ? { name: m.name, profile: m.profile, model: m.model } : {
      name: m.name, system: m.system, description: m.description, model: m.model,
      permission_preset: m.permission_preset ?? "editor", permissions: resolvePermissions(m.permission_preset, m.permissions),
    };
    const id = `ocv2-${m.name}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const dir = taskDir(id);
    const memberWorkdir = expandWorkdir(m.workdir ?? workdir, { taskid: id, panel_id, name: m.name });
    const entry = {
      task_id: id, panel_id, name: m.name, out_dir: dir, model: m.model, profile, workdir: memberWorkdir,
      spawn_state: "pending", pid: undefined as number | undefined,
    };
    return { m, entry, agentSpec };
  });
  const manifest_path = panelManifestPath(panel_id);
  const manifest = {
    panel_id,
    spawned_at: new Date().toISOString(),
    packet,
    workdir,
    linger_secs: linger,
    stall_secs: stall,
    status: "spawning",
    complete: false,
    members: planned.map(({ entry }) => entry),
    error: undefined as string | undefined,
  };
  // Persist ALL assigned IDs first. A crash or partial failure must not look complete.
  workflowAssignment?.(planned.map(({ entry: { task_id, panel_id, name } }) => ({ task_id, panel_id, name })));
  writePanelManifest(manifest);
  let active: typeof planned[number] | undefined;
  try {
    for (const member of planned) {
      active = member;
      const { m, entry, agentSpec } = member;
      const id = entry.task_id;
      entry.spawn_state = "starting";
      writePanelManifest(manifest);
      const meta = {
        name: m.name, panel_id, model: m.model, profile: entry.profile, workdir: entry.workdir,
        spawned_at: new Date().toISOString(), linger_secs: linger, stall_secs: stall,
        pid: undefined as number | undefined,
      };
      // Exclusive creation prevents collisions; metadata makes preparation failures discoverable.
      mkdirSync(taskDir(id));
      writeTaskMeta(id, meta);
      mkdirSync(taskPath(id, "inbox"));
      mkdirSync(entry.workdir, { recursive: true });
      writeFileSync(taskPath(id, "agent.json"), JSON.stringify(agentSpec));
      writeFileSync(taskPath(id, "packet.md"), m.packet ?? packet);
      const pid = await spawnRunner(taskDir(id), entry.workdir, linger, stall, !!workflowAssignment);
      entry.pid = meta.pid = pid;
      entry.spawn_state = "started";
      spawned.push({ task_id: id, panel_id, name: m.name, pid, out_dir: taskDir(id) });
      writePanelManifest(manifest);
      writeTaskMeta(id, meta);
    }
    manifest.status = "complete";
    manifest.complete = true;
    writePanelManifest(manifest);
  } catch (error) {
    if (active && active.entry.spawn_state !== "started") active.entry.spawn_state = "failed";
    manifest.status = "partial";
    manifest.complete = false;
    manifest.error = String(error);
    try { writePanelManifest(manifest); } catch (persistError) { log("partial manifest update failed", panel_id, persistError); }
    log("partial spawn", panel_id, error);
    return { panel_id, manifest_path, spawned, error: String(error), failedEntry: active?.entry };
  }
  log("spawned", panel_id, spawned.map((s) => s.task_id).join(", "));
  return { panel_id, manifest_path, spawned };
}

server.registerTool(
  "spawn_panel",
  {
    description: "Spawn OpenCode agents in parallel. Each gets a pinned model and a working directory. Returns task IDs for panel_status and panel_result.",
    inputSchema: { ...runArguments, members: z.array(Member).min(1).describe("Panel members to spawn in parallel") },
    outputSchema: { panel_id: z.string(), manifest_path: z.string(), spawned: z.array(Spawned) },
  },
  async ({ members, packet, workdir, linger_secs, stall_secs }) => {
    const { error, panel_id, manifest_path, spawned } = await launchMembers(members, packet, workdir, linger_secs, stall_secs);
    const result = { panel_id, manifest_path, spawned };
    const text = error
      ? `Panel \`${result.panel_id}\` only partially spawned (${result.spawned.length}/${members.length}). Recover member IDs from \`${result.manifest_path}\`. Error: ${error}`
      : `Spawned ${result.spawned.length} in panel \`${result.panel_id}\`:\n${result.spawned.map(s => `- \`${s.task_id}\` **${s.name}** (pid ${s.pid})`).join("\n")}`;
    return { structuredContent: result, content: [{ type: "text", text }], ...(error && { isError: true }) };
  },
);

server.registerTool(
  "spawn_agent",
  {
    description: "Run one OpenCode worker from an inline definition or a saved OpenCode profile. Poll panel_status with the returned task_id, then read panel_result.",
    inputSchema: {
      ...runArguments,
      linger_secs: runArguments.linger_secs.unwrap().nonnegative().optional(),
      stall_secs: runArguments.stall_secs.unwrap().nonnegative().optional(),
      agent: SingleAgent.describe("Pass { profile, name?, model? } or an inline { name, model, system?, description?, permission_preset?, permissions? }."),
    },
    outputSchema: Spawned.extend({ manifest_path: z.string(), pid: z.number().optional() }).shape,
  },
  async ({ agent, packet, workdir, linger_secs, stall_secs }) => {
    const member = namedMember(agent);
    const { panel_id, manifest_path, spawned, failedEntry, error } = await launchMembers([member], packet, workdir, linger_secs, stall_secs);
    const { task_id, name, pid, out_dir } = (spawned[0] ?? failedEntry)!;
    const result = { task_id, name, pid, out_dir, panel_id, manifest_path };
    if (error) return {
      isError: true, structuredContent: result,
      content: [{ type: "text", text: `Check task ${task_id} and manifest ${manifest_path} before retrying. ${error}` }],
    };
    return {
      structuredContent: result,
      content: [{ type: "text", text: `Started ${member.name} as ${result.task_id} in ${panel_id}. Check panel_status with that task_id.` }],
    };
  },
);

server.registerTool(
  "panel_status",
  {
    description: "Get status of a spawned panel member. stale=true means a running member has produced no message activity for its stall window.",
    annotations: { readOnlyHint: true },
    inputSchema: { task_id: TaskId },
    outputSchema: TaskInfo.shape,
  },
  async ({ task_id }) => {
    const t = readTask(task_id);
    if (!t) return { content: [{ type: "text", text: `unknown task_id: ${task_id}` }], isError: true };
    const text = [
      `**${t.name ?? task_id}** is ${t.status ?? "in an unknown state"}${t.turn ? ` (turn ${t.turn})` : ""}${t.resumable ? " · resumable" : ""}${t.terminal ? " · terminal" : ""}`,
      `task: \`${t.task_id}\`${t.panel_id ? ` · panel: \`${t.panel_id}\`` : ""} · model: \`${t.model?.providerID ?? "?"}/${t.model?.id ?? "?"}\` · session: \`${t.session_id ?? "unknown"}\``,
      `pid ${t.pid} ${t.live ? "live" : "dead"}${t.stale ? " · **stale**" : ""} · updated ${shortTime(t.updated_at)}${t.linger_expires_at ? ` · expires ${shortTime(t.linger_expires_at)}` : ""}${t.last_error ? `\nerror: ${t.last_error}` : ""}`,
    ].join("\n");
    return { structuredContent: t, content: [{ type: "text", text }] };
  },
);

server.registerTool(
  "panel_list",
  {
    description: "List panel members and statuses (scans task directory). Pass panel_id to list one panel.",
    annotations: { readOnlyHint: true },
    inputSchema: { panel_id: PanelId.optional().describe("Filter to one panel") },
    outputSchema: { tasks: z.array(TaskInfo) },
  },
  async ({ panel_id }) => {
    const ids = taskIds();
    const tasks = ids.map(readTask).filter((t: any) => t && (!panel_id || t.panel_id === panel_id));
    const counts = new Map<string, number>();
    for (const t of tasks) counts.set(t.status ?? "?", (counts.get(t.status ?? "?") ?? 0) + 1);
    const summary = [...counts.entries()].map(([s, n]) => `${n} ${s}`).join(", ");
    const text = tasks.length
      ? `${tasks.length} task${tasks.length === 1 ? "" : "s"} (${summary}):\n${tasks.map(taskLine).join("\n")}`
      : "No tasks.";
    return { structuredContent: { tasks }, content: [{ type: "text", text }] };
  },
);

server.registerTool(
  "panel_result",
  {
    description: "Fetch a member's accumulated result text (result.md) plus its status.",
    annotations: { readOnlyHint: true },
    inputSchema: { task_id: TaskId },
    outputSchema: {
      task_id: z.string(),
      status: z.string().optional(),
      last_error: z.string().optional(),
      result: z.string(),
    },
  },
  async ({ task_id }) => {
    const t = readTask(task_id);
    if (!t) return { content: [{ type: "text", text: `unknown task_id: ${task_id}` }], isError: true };
    const resultFile = taskPath(task_id, "result.md");
    const result = existsSync(resultFile) ? readFileSync(resultFile, "utf8") : "";
    const out = { task_id, status: t.status, last_error: t.last_error, result };
    const meta = `_**${t.name ?? task_id}** (${t.status ?? "unknown"})_${t.last_error ? `\nLast error: ${t.last_error}` : ""}`;
    const text = `${meta}\n${result.trim() || "_(no output yet)_"}`;
    return {
      structuredContent: out,
      content: [{ type: "text", text }],
    };
  },
);

server.registerTool(
  "panel_send",
  {
    description: "Send a follow-up prompt to a live panel member (continues its session).",
    inputSchema: { task_id: TaskId, text: z.string() },
    outputSchema: { task_id: z.string(), queued: z.string() },
  },
  async ({ task_id, text }) => {
    const t = readTask(task_id);
    if (!t) return { content: [{ type: "text", text: `unknown task_id: ${task_id}` }], isError: true };
    if (["exited", "cancelled"].includes(t.status) || !t.live) {
      return {
        content: [{ type: "text", text: `task ${task_id} is ${t.status ?? "dead"}; cannot send follow-up` }],
        isError: true,
      };
    }
    const queued = publishFollowup(task_id, text);
    const out = { task_id, queued };
    const msg = `Queued \`${queued}\` for **${t.name ?? task_id}** (${t.status ?? "?"})`;
    return { structuredContent: out, content: [{ type: "text", text: msg }] };
  },
);

server.registerTool(
  "panel_cancel",
  {
    description: "Request cancellation and wait for process stop. process_stopped proves exit; cancelled additionally requires runner acknowledgement. status is the last runner snapshot, which may be stale after forced termination.",
    inputSchema: { task_id: TaskId },
    outputSchema: {
      task_id: z.string(),
      cancelled: z.boolean().describe("True only when stopped AND runner status acknowledges cancellation"),
      process_stopped: z.boolean().describe("Known runner PID was observed stopped"),
      cancellation_acknowledged: z.boolean().describe("Last runner status is cancelled; does not alone prove exit"),
      status: z.string().optional().describe("Last runner-written status; may remain running after forced stop"),
    },
  },
  async ({ task_id }) => {
    const t = readTask(task_id);
    if (!t) return { content: [{ type: "text", text: `unknown task_id: ${task_id}` }], isError: true };
    const r = await cancelTask(task_id);
    const out = { task_id, ...r };
    const outcome = r.cancelled ? "Cancelled (runner acknowledged, process stopped)"
      : r.process_stopped ? "Process stopped; runner did not acknowledge cancellation"
      : r.cancellation_acknowledged ? "Runner acknowledged cancellation; process stop unconfirmed"
      : "Cancellation requested; process stop unconfirmed";
    const msg = `${outcome} for **${t.name ?? task_id}** (last runner status: ${r.status ?? "unknown"})`;
    return { structuredContent: out, content: [{ type: "text", text: msg }], isError: !r.process_stopped };
  },
);

/** Poll to exit, escalate once; never conflate forced stop with runner acknowledgement. */
async function cancelTask(task_id: string) {
  const before = readTask(task_id);
  if (!before) throw new Error(`unknown task_id: ${task_id}`);
  writeFileSync(taskPath(task_id, "CANCEL"), new Date().toISOString());
  const pid = before.pid;
  const deadline = Date.now() + 10_000;
  let signalled = false;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) break;
    if (!signalled && Date.now() > deadline - 7_500) {
      try { process.kill(pid, "SIGTERM"); } catch {}
      signalled = true;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const after = readTask(task_id);
  const processStopped = Number.isSafeInteger(pid) && pid > 0 && !pidAlive(pid) && !after?.live;
  return cancellationOutcome(processStopped, after?.status);
}

server.registerTool(
  "panel_overview",
  {
    description: "Get statuses for every member of one panel (by panel_id from spawn_panel).",
    annotations: { readOnlyHint: true },
    inputSchema: { panel_id: PanelId },
    outputSchema: { panel_id: z.string(), tasks: z.array(TaskInfo) },
  },
  async ({ panel_id }) => {
    const tasks = readPanel(panel_id);
    if (!tasks.length) return { content: [{ type: "text", text: `unknown panel_id: ${panel_id}` }], isError: true };
    const text = `Panel \`${panel_id}\` has ${tasks.length} ${tasks.length === 1 ? "member" : "members"}.\n\n${tasks.map(taskLine).join("\n")}`;
    return { structuredContent: { panel_id, tasks }, content: [{ type: "text", text }] };
  },
);

server.registerTool(
  "panel_results",
  {
    description: "Fetch accumulated results for every member of one panel.",
    annotations: { readOnlyHint: true },
    inputSchema: { panel_id: PanelId },
    outputSchema: {
      panel_id: z.string(),
      results: z.array(z.object({ task_id: z.string(), status: z.string().optional(), last_error: z.string().optional(), result: z.string() })),
    },
  },
  async ({ panel_id }) => {
    const tasks = readPanel(panel_id);
    if (!tasks.length) return { content: [{ type: "text", text: `unknown panel_id: ${panel_id}` }], isError: true };
    const results = tasks.map((t: any) => {
      const f = taskPath(t.task_id, "result.md");
      return { task_id: t.task_id, status: t.status, last_error: t.last_error, result: existsSync(f) ? readFileSync(f, "utf8") : "" };
    });
    const text = results.map((r: any) => `_**${r.task_id}** (${r.status ?? "unknown"})_\n${r.result.trim() || "_(no output yet)_"}`).join("\n\n");
    return { structuredContent: { panel_id, results }, content: [{ type: "text", text }] };
  },
);

server.registerTool(
  "panel_broadcast",
  {
    description: "Send the same follow-up prompt to every live member of one panel.",
    inputSchema: { panel_id: PanelId, text: z.string() },
    outputSchema: { panel_id: z.string(), queued: z.array(z.object({ task_id: z.string(), queued: z.string() })) },
  },
  async ({ panel_id, text }) => {
    const tasks = readPanel(panel_id).filter((t: any) => t.live && !["exited", "cancelled"].includes(t.status));
    if (!tasks.length) return { content: [{ type: "text", text: `no live members in panel: ${panel_id}` }], isError: true };
    const queued = tasks.map((t: any) => {
      return { task_id: t.task_id, queued: publishFollowup(t.task_id, text) };
    });
    const msg = `Broadcast queued for ${queued.length} member(s) in \`${panel_id}\``;
    return { structuredContent: { panel_id, queued }, content: [{ type: "text", text: msg }] };
  },
);

server.registerTool(
  "panel_cancel_panel",
  {
    description: "Request cancellation for every member and wait for process stop. Each result separates process_stopped from cancellation_acknowledged; cancelled requires both.",
    inputSchema: { panel_id: PanelId },
    outputSchema: {
      panel_id: z.string(),
      results: z.array(z.object({
        task_id: z.string(),
        cancelled: z.boolean().describe("Stopped AND acknowledged by runner"),
        process_stopped: z.boolean().describe("Known runner PID observed stopped"),
        cancellation_acknowledged: z.boolean().describe("Last runner status is cancelled"),
        status: z.string().optional().describe("Last runner snapshot; may be stale after forced stop"),
      })),
    },
  },
  async ({ panel_id }) => {
    const tasks = readPanel(panel_id);
    if (!tasks.length) return { content: [{ type: "text", text: `unknown panel_id: ${panel_id}` }], isError: true };
    const results: any[] = [];
    for (const t of tasks) {
      const r = await cancelTask(t.task_id);
      results.push({ task_id: t.task_id, ...r });
    }
    const ok = results.every((r) => r.process_stopped);
    const msg = `Panel \`${panel_id}\` cancel: ${results.filter((r) => r.process_stopped).length}/${results.length} stopped; ${results.filter((r) => r.cancellation_acknowledged).length}/${results.length} runner-acknowledged. Status fields are last runner snapshots.`;
    return { structuredContent: { panel_id, results }, content: [{ type: "text", text: msg }], isError: !ok };
  },
);

server.registerTool(
  "panel_cleanup",
  {
    description:
      "Delete terminal panel task dirs + server manifests. Defaults to dry-run: reports candidates, deletes nothing. Live or resumable members are always skipped.",
    inputSchema: {
      older_than_days: z.number().nonnegative().optional().describe("Only panels idle this long qualify (default 7; 0 = any known age). Unknown ages are always skipped."),
      panel_id: PanelId.optional().describe("Restrict to one panel"),
      dry_run: z.boolean().optional().describe("Report only, delete nothing (default true)"),
    },
    outputSchema: {
      dry_run: z.boolean(),
      deleted: z.array(z.string()).describe("Panel ids deleted (or that would be deleted when dry_run)"),
      skipped: z.array(z.object({ panel_id: z.string(), reason: z.string() })),
    },
  },
  async ({ older_than_days, panel_id, dry_run }) => {
    const days = older_than_days ?? 7;
    const dry = dry_run ?? true;
    const panelIds = new Set<string>();
    for (const f of readdirSync(PANELS_ROOT)) {
      if (f.endsWith(".json") && isValidPanelId(f.slice(0, -5))) panelIds.add(f.slice(0, -5));
    }
    for (const d of taskIds()) {
      const pid2 = readTask(d)?.panel_id;
      if (pid2) panelIds.add(pid2);
    }
    const targets = panel_id ? [panel_id] : [...panelIds];
    const deleted: string[] = [];
    const skipped: { panel_id: string; reason: string }[] = [];
    for (const pid of targets) {
      if (readJSON(panelManifestPath(pid))?.status === "spawning") {
        skipped.push({ panel_id: pid, reason: "panel spawn incomplete" });
        continue;
      }
      const tasks = readPanel(pid);
      const reason = panelCleanupReason(tasks, days, Date.now());
      if (reason) {
        skipped.push({ panel_id: pid, reason });
        continue;
      }
      if (dry) {
        deleted.push(pid);
        continue;
      }
      // Re-verify death immediately before deleting; never delete under a live pid.
      const fresh = readPanel(pid);
      if (panelCleanupReason(fresh, days, Date.now()) || fresh.some((t: any) => pidAlive(t.pid))) {
        skipped.push({ panel_id: pid, reason: "became live" });
        continue;
      }
      for (const t of fresh) {
        rmSync(taskDir(t.task_id), { recursive: true, force: true });
      }
      rmSync(panelManifestPath(pid), { force: true });
      deleted.push(pid);
    }
    const text = dry
      ? `Dry-run cleanup: ${deleted.length} panel(s) would be deleted, ${skipped.length} skipped.`
      : `Cleanup: deleted ${deleted.length} panel(s), skipped ${skipped.length}.`;
    return { structuredContent: { dry_run: dry, deleted, skipped }, content: [{ type: "text", text }] };
  },
);

let modelsCache: { at: number; data: unknown } | undefined;
server.registerTool(
  "panel_models",
  {
    description: "List models available to opencode on this machine (cached 60s).",
    inputSchema: {},
    outputSchema: { models: z.array(ModelInfo) },
  },
  async () => {
    const render = (models: any[]) => {
      const byProv = new Map<string, any[]>();
      for (const m of models) {
        const arr = byProv.get(m.providerID) ?? [];
        arr.push(m);
        byProv.set(m.providerID, arr);
      }
      const groups = [...byProv.entries()].map(
        ([p, ms]) => `**${p}** (${ms.length})\n\n${ms.map((m) => `- \`${m.id}\`${m.name && m.name !== m.id ? ` (${m.name})` : ""}`).join("\n")}`,
      );
      return `${models.length} models available:\n\n${groups.join("\n\n")}`;
    };
    if (modelsCache && Date.now() - modelsCache.at < 60_000) {
      return {
        structuredContent: { models: modelsCache.data },
        content: [{ type: "text", text: render(modelsCache.data as any[]) }],
      };
    }
    const out = await new Promise<string>((resolveP, reject) => {
      const child = spawn(BUN, [MODELS], { cwd: HERE, env: process.env });
      let buf = "";
      child.stdout.on("data", (d) => (buf += d));
      child.on("error", reject);
      child.on("exit", (c) => (c === 0 ? resolveP(buf) : reject(new Error(`models-list exited ${c}`))));
    });
    const data = dedupeModels(JSON.parse(out));
    modelsCache = { at: Date.now(), data };
    return {
      structuredContent: { models: data },
      content: [{ type: "text", text: render(data) }],
    };
  },
);

const workflowWorkers: Workers = {
  async launch(jobs, workdir, stall, assigned) {
    const members = jobs.map(j => ({ ...namedMember(j.agent), workdir: j.workdir, packet: j.packet }));
    const run = await launchMembers(members, "", workdir, 0, stall, assigned);
    if (run.error) throw new Error(run.error);
  },
  inspect: readTask,
  output: id => readFileSync(taskPath(id, "result.md"), "utf8").replace(/^\s*## Turn 1\r?\n\r?\n/, ""),
  stop: async id => (await cancelTask(id)).process_stopped,
};

if (process.argv[2] === "--workflow-worker") {
  await driveWorkflow(new WorkflowStore(process.argv[3] ?? ""), workflowWorkers);
} else {
  registerWorkflowTools(server, fileURLToPath(import.meta.url));
  await server.connect(new StdioServerTransport());
  log("server up");
}
