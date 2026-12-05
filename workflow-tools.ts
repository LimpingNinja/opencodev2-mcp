import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { RuleSource, WorkflowID, WorkflowStore, catalog, defaultRoot, loadRules, type Request } from "./workflow-store.ts";
import { Ruleset } from "./workflow-rules.ts";

const query = { workflow_id: WorkflowID };
const source = { ruleset: RuleSource.describe("Inline version 1 rules or a saved workflow name"),
  workdir: z.string().min(1).describe("Absolute project directory used for the run and saved ruleset lookup") };
const readOnly = { readOnlyHint: true };
const status = z.enum(["starting", "running", "waiting", "paused", "completed", "failed", "cancelled", "interrupted"]);
const attempt = z.object({
  number: z.number(), step: z.string(), visit: z.number(), type: z.enum(["agent", "parallel", "input", "wait"]),
  status: z.enum(["running", "completed", "failed", "cancelled"]), started_at: z.string(), finished_at: z.string().optional(),
  tasks: z.array(z.object({ task_id: z.string(), panel_id: z.string(), name: z.string() })),
  outcome: z.string().optional(), next: z.string().optional(), error: z.string().optional(),
});
const summary = { workflow_id: WorkflowID, name: z.string(), status, step: z.string().optional(), updated_at: z.string() };
const control = z.enum(["pause", "resume", "cancel"]);
const stateSchema = {
  ...summary, created_at: z.string(), workdir: z.string(), pid: z.number().optional(), error: z.string().optional(),
  attempts: z.array(attempt), exhausted: z.array(z.object({ step: z.string(), next: z.string(), after_attempt: z.number() })),
  waiting: z.object({ type: z.enum(["input", "wait"]), attempt: z.number(), prompt: z.string().optional(),
    choices: z.array(z.string()).optional(), until: z.string().optional() }).optional(),
  requested: control,
};
function reply<T extends Record<string, unknown>>(data: T) {
  return { structuredContent: data, content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

async function startDriver(entry: string, store: WorkflowStore) {
  const child = spawn(process.execPath, [entry, "--workflow-worker", store.id], { detached: true, stdio: "ignore", windowsHide: true });
  await new Promise<void>((ok, fail) => { child.once("error", fail); child.once("spawn", ok); });
  child.unref();
}

export function registerWorkflowTools(server: McpServer, entry: string) {
  server.registerTool("workflow_catalog", {
    description: "List named project and personal workflow files available from this project.",
    annotations: readOnly, inputSchema: { workdir: source.workdir },
    outputSchema: { rulesets: z.array(z.object({ name: z.string(), path: z.string() })) },
  }, async ({ workdir }) => reply({ rulesets: catalog(workdir) }));

  server.registerTool("workflow_validate", {
    description: "Check a workflow ruleset and its transitions without starting any workers.",
    annotations: readOnly, inputSchema: source,
    outputSchema: { name: z.string(), version: z.literal(1), start: z.string(), steps: z.array(z.string()) },
  }, async ({ ruleset, workdir }) => {
    const rules = loadRules(ruleset, workdir);
    return reply({ name: rules.name, version: rules.version, start: rules.start ?? rules.steps[0]!.id, steps: rules.steps.map(s => s.id) });
  });

  server.registerTool("workflow_start", {
    description: "Start an independent workflow driver. It runs the saved rules until completion, a wait, or a failure.",
    inputSchema: { ...source, packet: z.string().min(1), stall_secs: z.number().nonnegative().optional() },
    outputSchema: { workflow_id: WorkflowID, name: z.string() },
  }, async ({ ruleset, workdir, packet, stall_secs }) => {
    const rules = loadRules(ruleset, workdir);
    const store = WorkflowStore.create({ rules, workdir, packet, stall_secs: stall_secs ?? 300 });
    try {
      await startDriver(entry, store);
    } catch (err) {
      // The child may have started before its PID could be persisted. Never replay it here.
      throw new Error(`Could not confirm workflow start. Check ${store.id}: ${String(err)}`);
    }
    return reply({ workflow_id: store.id, name: rules.name });
  });

  server.registerTool("workflow_status", {
    description: "Read the workflow snapshot, attempts, selected routes, worker IDs and pending input or deadline.",
    annotations: readOnly, inputSchema: { ...query, include_rules: z.boolean().optional() },
    outputSchema: { ...stateSchema, ruleset: Ruleset.optional() },
  }, async ({ workflow_id, include_rules }) => {
    const store = new WorkflowStore(workflow_id);
    return reply({ ...store.snapshot(), requested: store.controlState().action,
      ...(include_rules && { ruleset: store.read<Request>("request.json").rules }) });
  });
  server.registerTool("workflow_list", {
    description: "Find workflow runs by status or ruleset name. Returns recent updates first.",
    annotations: readOnly, inputSchema: { status: status.optional(), name: z.string().optional() },
    outputSchema: { workflows: z.array(z.object(summary)) },
  }, async filter => {
    const ids = existsSync(defaultRoot) ? readdirSync(defaultRoot).filter(id => WorkflowID.safeParse(id).success) : [];
    const workflows = ids.flatMap(id => {
      const store = new WorkflowStore(id);
      if (!existsSync(store.path("state.json"))) return [];
      const s = store.snapshot();
      if ((filter.status && filter.status !== s.status) || (filter.name && filter.name !== s.name)) return [];
      return [{ workflow_id: id, name: s.name, status: s.status, step: s.step, updated_at: s.updated_at }];
    }).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return reply({ workflows });
  });
  server.registerTool("workflow_result", {
    description: "Read a finished attempt's saved output. Omit attempt for the most recent finished attempt.",
    annotations: readOnly, inputSchema: { ...query, attempt: z.number().int().positive().optional() },
    outputSchema: { workflow_id: WorkflowID, status, attempt, result: z.string() },
  }, async ({ workflow_id, attempt }) => {
    const store = new WorkflowStore(workflow_id);
    const s = store.snapshot();
    const found = attempt ? s.attempts.find(a => a.number === attempt) : s.attempts.findLast(a => a.finished_at);
    if (!found?.finished_at) throw new Error("No finished result for this attempt");
    return reply({ workflow_id, status: s.status, attempt: found, result: store.result(found.number) });
  });
  server.registerTool("workflow_answer", {
    description: "Answer a workflow input step. Use its exact attempt number and one of the declared outcomes when choices are present.",
    inputSchema: { ...query, attempt: z.number().int().positive(), answer: z.string().min(1), outcome: z.string().optional() },
    outputSchema: { workflow_id: WorkflowID, attempt: z.number(), accepted: z.boolean() },
  }, async ({ workflow_id, attempt, answer, outcome }) => {
    new WorkflowStore(workflow_id).answer(attempt, { answer, outcome });
    return reply({ workflow_id, attempt, accepted: true });
  });
  server.registerTool("workflow_control", {
    description: "Pause at a step boundary, resume the run, or cancel the workflow and its active workers. Query status for acknowledgement.",
    inputSchema: { ...query, action: control },
    outputSchema: { workflow_id: WorkflowID, requested: control },
  }, async ({ workflow_id, action }) => {
    const store = new WorkflowStore(workflow_id);
    const state = store.snapshot();
    store.control(action);
    if (state.status === "interrupted" && action !== "pause") await startDriver(entry, store);
    return reply({ workflow_id, requested: action });
  });
}
