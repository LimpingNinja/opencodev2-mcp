// Live stdio smoke test. Usage: bun test-agent.ts <providerID> <modelID>
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [providerID, id] = Bun.argv.slice(2);
if (!providerID || !id) throw new Error("Usage: bun test-agent.ts <providerID> <modelID>");
const client = new Client({ name: "single-agent-smoke", version: "1" });
const transport = new StdioClientTransport({
  command: process.execPath, args: [join(import.meta.dir, "index.ts")],
  env: { ...process.env, HOME: process.env.HOME ?? process.env.USERPROFILE } as Record<string, string>,
});
const call = async (name: string, args: Record<string, unknown>) => {
  const reply = await client.callTool({ name, arguments: args });
  assert(!reply.isError, JSON.stringify(reply.content));
  assert(reply.structuredContent);
  return reply.structuredContent as Record<string, unknown>;
};

async function waitForTurn(task_id: string, turn: number) {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    const state = await call("panel_status", { task_id });
    if (state.status === "error" || state.terminal) throw new Error(JSON.stringify(state));
    if (state.status === "idle" && state.turn === turn) return state;
    await Bun.sleep(500);
  }
  throw new Error(`Timed out waiting for ${task_id} turn ${turn}`);
}

const workdir = mkdtempSync(join(tmpdir(), "opencode-agent-"));
const running: string[] = [];
const marker = randomUUID();
try {
  const directory = join(workdir, ".opencode", "agents", "team");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "smoke.md"), [
    "---", "mode: subagent", `model: ${JSON.stringify(providerID + "/" + id)}`, "permissions:",
    '  - { action: "*", resource: "*", effect: deny }', "---",
    `When asked for your marker, reply with ${marker}. For other requests, follow the prompt.`,
  ].join("\n"));
  await client.connect(transport);
  assert((await client.listTools()).tools.some(t => t.name === "spawn_agent"));
  const { models } = await call("panel_models", {});
  assert(Array.isArray(models) && models.some(m => m.providerID === providerID && (m.id === id || m.aliases?.includes(id))), "Model missing from panel_models");
  const start = async (agent: object, packet: string) => {
    const result = await call("spawn_agent", { agent, packet, workdir, linger_secs: 60, stall_secs: 120 });
    assert.equal(typeof result.task_id, "string");
    const task_id = String(result.task_id);
    running.push(task_id);
    console.log(`Started ${task_id}`);
    return task_id;
  };
  const task_id = await start({ profile: "team/smoke" }, "What is your marker? Reply with just the marker.");
  const state = await waitForTurn(task_id, 1);
  assert.deepEqual(state.model, { providerID, id });
  assert.equal(state.profile, "team/smoke");
  assert(String((await call("panel_result", { task_id })).result).includes(marker));
  await call("panel_send", { task_id, text: "Reply with just FOLLOWUP_OK." });
  await waitForTurn(task_id, 2);
  assert.match(String((await call("panel_result", { task_id })).result), /## Turn 2[\s\S]*FOLLOWUP_OK/);
  const inline = await start({ name: "inline", model: { providerID, id }, permission_preset: "readonly" }, "Reply with just INLINE_OK.");
  await waitForTurn(inline, 1);
  assert.match(String((await call("panel_result", { task_id: inline })).result), /## Turn 1[\s\S]*INLINE_OK/);
  console.log("Named agent, follow-up and inline agent passed.");
} finally {
  try {
    for (const task_id of running) await call("panel_cancel", { task_id });
  } finally {
    await client.close();
    rmSync(workdir, { recursive: true, force: true });
  }
}
