// Live MCP check. Usage: bun test-workflow.ts <providerID> <modelID>
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { WorkflowState } from "./workflow-rules.ts";

const [providerID, id] = Bun.argv.slice(2);
if (!id || !providerID) throw new Error("Usage: bun test-workflow.ts <providerID> <modelID>");
async function connect() {
  const client = new Client({ name: "workflow-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, "index.ts")],
    env: { ...process.env, HOME: process.env.HOME ?? process.env.USERPROFILE } as Record<string, string> }));
  await client.listTools(); // Exercise the MCP client's output-schema validation too.
  return client;
}
let client = await connect();
async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  assert(!r.isError, JSON.stringify(r.content));
  return r.structuredContent as Record<string, unknown>;
}
const workdir = mkdtempSync(join(tmpdir(), "oc-workflow-smoke-"));
let workflow_id: string | undefined;
async function status() { return await call("workflow_status", { workflow_id }) as WorkflowState; }
async function waitFor(expected: string, recovering = false) {
  const end = Date.now() + 150_000;
  do {
    const s = await status();
    if (s.status === expected) return s;
    if (["failed", "cancelled", "interrupted"].includes(s.status) && !(recovering && s.status === "interrupted")) throw new Error(JSON.stringify(s));
    await Bun.sleep(200);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${expected}`);
}
try {
  const token = randomUUID();
  const agentDir = join(workdir, ".opencode", "agents");
  const rulesDir = join(workdir, ".opencode", "workflows");
  mkdirSync(agentDir, { recursive: true }); mkdirSync(rulesDir, { recursive: true });
  writeFileSync(join(agentDir, "reporter.md"), [
    "---", `model: ${JSON.stringify(providerID + "/" + id)}`, "permissions:",
    '  - { action: "*", resource: "*", effect: deny }', "---", `Your report contains only this ticket: ${token}`,
  ].join("\n"));
  const rules = { version: 1, name: "workflow smoke", steps: [
    { id: "report", type: "agent", agent: { profile: "reporter" }, prompt: "Report the ticket." },
    { id: "approval", type: "input", prompt: "Where should we send it?", routes: { proceed: "delay", stop: "$fail" } },
    { id: "delay", type: "wait", seconds: 0.15 },
    { id: "deliver", type: "agent", agent: { name: "delivery", model: { providerID, id }, permission_preset: "readonly" },
      include: ["report"], prompt: "Repeat the ticket and the destination from the approval answer, then select sent.", routes: { sent: "$done", missing: "$fail" } },
  ] };
  writeFileSync(join(rulesDir, "smoke.json"), JSON.stringify(rules));
  const { rulesets } = await call("workflow_catalog", { workdir });
  assert(Array.isArray(rulesets) && rulesets.some(r => r.name === "smoke"));
  await call("workflow_validate", { workdir, ruleset: "smoke" });
  workflow_id = String((await call("workflow_start", { workdir, ruleset: "smoke", packet: "Forward the ticket.", stall_secs: 90 })).workflow_id);
  console.log(`Started ${workflow_id}`);
  await client.close(); client = await connect();
  let s = await waitFor("waiting");
  assert.equal(s.waiting?.type, "input"); assert(s.waiting?.prompt?.includes(token));
  assert.equal(s.attempts[0]?.tasks.length, 1);
  const task = s.attempts[0]!.tasks[0]!.task_id;
  assert(s.pid && s.workflow_id === workflow_id);
  process.kill(s.pid, "SIGTERM"); // Only this fixture's idle driver.
  await waitFor("interrupted");
  await call("workflow_control", { workflow_id, action: "resume" });
  s = await waitFor("waiting", true); assert.equal(s.attempts[0]!.tasks[0]!.task_id, task);
  await call("workflow_control", { workflow_id, action: "pause" }); await waitFor("paused");
  await call("workflow_answer", { workflow_id, attempt: s.waiting!.attempt, answer: "mailroom", outcome: "proceed" });
  await call("workflow_control", { workflow_id, action: "resume" });
  s = await waitFor("completed"); assert.equal(s.attempts.length, 4); assert.equal(s.attempts[3]?.outcome, "sent");
  const { result } = await call("workflow_result", { workflow_id });
  assert(String(result).includes(token) && String(result).toLowerCase().includes("mailroom"));
  const { workflows } = await call("workflow_list", { name: rules.name, status: "completed" });
  assert(Array.isArray(workflows) && workflows.some(w => w.workflow_id === workflow_id));
  console.log("Passed saved rules, detached execution, driver recovery, pause, answer, timer, handoff and verdict.");
} finally {
  if (workflow_id) {
    const s = await status();
    if (!["completed", "failed", "cancelled"].includes(s.status)) {
      await call("workflow_control", { workflow_id, action: "cancel" }); await waitFor("cancelled");
    }
  }
  await client.close();
  rmSync(workdir, { recursive: true, force: true });
}
