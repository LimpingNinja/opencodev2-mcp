import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driveWorkflow, type Workers, type WorkflowJob } from "./workflow-engine.ts";
import { Ruleset, agentOutcome, type WorkflowState } from "./workflow-rules.ts";
import { WorkflowStore, catalog, loadRules } from "./workflow-store.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function directory() { const root = mkdtempSync(join(tmpdir(), "oc-workflow-")); roots.push(root); return root; }
const agent = { profile: "team/reviewer" };
const role = (id: string, options = {}) => ({ id, type: "agent", agent, prompt: id, ...options });
const gate = (id: string, options = {}) => ({ id, type: "input", prompt: id, ...options });
function setup(steps: object[]) {
  const root = directory();
  const rules = Ruleset.parse({ version: 1, name: "test", steps });
  return WorkflowStore.create({ rules, workdir: root, packet: "job packet", stall_secs: 30 }, root);
}
function workers(reply: (j: WorkflowJob) => string = j => j.id) {
  const jobs: WorkflowJob[] = [];
  const results = new Map<string, string>();
  const api: Workers = {
    async launch(batch, _wd, _stall, assigned) {
      const refs = batch.map((j, i) => ({ task_id: String(jobs.length + i + 1), panel_id: "panel-test", name: j.id }));
      assigned(refs);
      for (const [i, j] of batch.entries()) { jobs.push(j); results.set(refs[i]!.task_id, reply(j)); }
    },
    inspect: () => ({ live: false, pid: 1, status: "idle", turn: 1 }),
    output: id => results.get(id)!, stop: async () => true,
  };
  return { jobs, api };
}
async function until(store: WorkflowStore, predicate: (s: WorkflowState) => boolean) {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) { const s = store.state(); if (predicate(s)) return s; await Bun.sleep(5); }
  throw new Error(JSON.stringify(store.state()));
}

test("rules reject duplicate steps, unknown targets and ambiguous routes before launch", () => {
  for (const steps of [[role("a"), role("a")], [role("a", { on_exhausted: "oops" })],
    [role("a", { routes: { pass: "$done" }, next: "$done" })], [role("a", { include: ["typo"] })],
    [role("a", { on_exhausted: "b" }), role("b", { on_exhausted: "a" })]]) {
    expect(Ruleset.safeParse({ version: 1, name: "wrong", steps }).success).toBe(false);
  }
  expect(agentOutcome("OUTCOME: pass\nkeep looking")).toBeUndefined();
  expect(agentOutcome("report\r\nOUTCOME: revise\r\n")).toBe("revise");
});

test("bounded loop sends the last review to arbitration on the fourth entry", async () => {
  const s = setup([role("work", { max_visits: 3, on_exhausted: "arbiter" }),
    role("check", { max_visits: 3, routes: { revise: "work", pass: "$done" } }), role("arbiter", { include: ["work"] })]);
  const { api, jobs } = workers(j => j.id === "check" ? "missing case\nOUTCOME: revise" : "implemented change");
  await driveWorkflow(s, api, 1);
  expect(s.state().status).toBe("completed");
  expect(jobs.map(j => j.id)).toEqual(["work", "check", "work", "check", "work", "check", "arbiter"]);
  expect(jobs.at(-1)?.packet).toContain("Result from check, visit 3");
  expect(jobs.at(-1)?.packet).toContain("Result from work, visit 3");
  expect(s.state().exhausted).toEqual([{ step: "work", next: "arbiter", after_attempt: 6 }]);
});

test("invalid verdict follows on_error with its original evidence", async () => {
  const s = setup([role("judge", { routes: { pass: "$done" }, on_error: "manual" }), role("manual")]);
  const { api, jobs } = workers(() => "I think this passes.");
  await driveWorkflow(s, api);
  expect(s.state().attempts[0]?.status).toBe("failed");
  expect(jobs[1]?.packet).toContain("I think this passes.");
  expect(s.state().status).toBe("completed");
});

test("human gates accept one answer per visit and a manual pause holds the handoff", async () => {
  const s = setup([gate("approve", { routes: { yes: "build", no: "$fail" } }), role("build")]);
  const { jobs, api } = workers();
  const run = driveWorkflow(s, api, 2);
  await until(s, v => v.status === "waiting");
  s.control("pause"); await until(s, v => v.status === "paused");
  expect(() => s.answer(2, { answer: "yes", outcome: "yes" })).toThrow();
  expect(() => s.answer(1, { answer: "yes", outcome: "maybe" })).toThrow();
  const response = { answer: "Use the test branch", outcome: "yes" };
  s.answer(1, response); s.answer(1, response);
  expect(() => s.answer(1, { answer: "other", outcome: "no" })).toThrow();
  expect(jobs).toHaveLength(0);
  s.control("resume"); await run;
  expect(jobs[0]?.packet).toContain(response.answer);
  expect(s.result(1)).toBe(response.answer);
});

test("parallel jobs join in declaration order and waits preserve the previous report", async () => {
  const s = setup([{ type: "parallel", id: "pair", prompt: "inspect both",
    jobs: ["left", "right"].map(id => ({ id, agent, prompt: id, workdir: id })) },
    { id: "timer", type: "wait", seconds: 0.015 }, role("collect")]);
  const { jobs, api } = workers();
  await driveWorkflow(s, api, 1);
  expect(s.state().attempts[0]?.tasks).toHaveLength(2);
  expect(jobs[0]?.workdir).toBe(join(s.state().workdir, "left"));
  expect(jobs.at(-1)?.packet).toContain("Job left\nleft\n\nJob right\nright");
});

test("cancel interrupts a live step and prevents the next start", async () => {
  const s = setup([role("busy"), role("next")]);
  const { jobs, api } = workers();
  let live = true;
  api.inspect = () => ({ live, pid: 1, status: "running" });
  api.stop = async () => { live = false; return true; };
  const run = driveWorkflow(s, api, 2);
  await until(s, v => !!v.attempts[0]?.tasks.length);
  s.control("cancel"); await run;
  expect(live).toBe(false);
  expect(s.state().status).toBe("cancelled");
  expect(jobs).toHaveLength(1);
});

test("recovery collects an assigned worker without launching it again", async () => {
  const s = setup([role("busy"), role("next")]);
  const state = s.state();
  state.status = "running"; state.attempts.push({ number: 1, step: "busy", type: "agent", visit: 1,
    started_at: state.created_at, status: "running", tasks: [{ task_id: "old", panel_id: "p", name: "busy" }] });
  s.save(state);
  const { jobs, api } = workers();
  api.output = () => "recovered result";
  await Promise.all([driveWorkflow(s, api), driveWorkflow(s, api)]);
  expect(jobs.map(j => j.id)).toEqual(["next"]);
  expect(jobs[0]?.packet).toContain("recovered result");
  expect(s.state().attempts).toHaveLength(2);
});

test("project workflow files can be discovered by name, validated and snapshotted", () => {
  const root = directory(), dir = join(root, ".opencode", "workflows");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ship.json"), JSON.stringify({ version: 1, name: "ship", steps: [gate("check")] }));
  expect(catalog(root)).toContainEqual({ name: "ship", path: join(dir, "ship.json") });
  const rules = loadRules("ship", root);
  const s = WorkflowStore.create({ rules, workdir: root, packet: "go", stall_secs: 30 }, root);
  writeFileSync(join(dir, "ship.json"), "{}");
  expect(s.read<{ rules: unknown }>("request.json").rules).toEqual(rules);
  expect(() => loadRules("../ship", root)).toThrow();
});

test("an uncertain launch stays interrupted, including when cancellation was requested", async () => {
  const s = setup([role("update", { on_error: "retry" }), role("retry")]);
  const state = s.state();
  state.status = "running";
  state.attempts.push({ step: "update", number: 1, visit: 1, type: "agent", status: "running",
    started_at: state.created_at, tasks: [{ task_id: "unknown", panel_id: "p", name: "update" }] });
  s.save(state);
  const { api, jobs } = workers(); api.inspect = () => undefined;
  s.control("cancel"); await driveWorkflow(s, api);
  expect(s.state().status).toBe("interrupted");
  expect(s.state().error).toContain("unknown");
  expect(jobs).toHaveLength(0);
});

test("parallel failure keeps successful sibling evidence for the error handler", async () => {
  const s = setup([{ id: "group", type: "parallel", prompt: "check", on_error: "reconcile",
    jobs: ["first", "second"].map(id => ({ id, agent, prompt: id })) }, role("reconcile")]);
  const { api, jobs } = workers(() => "observed fact");
  api.inspect = id => ({ live: false, status: id === "2" ? "error" : "idle", turn: 1, last_error: "timeout" });
  await driveWorkflow(s, api);
  expect(s.state().status).toBe("completed");
  expect(jobs.at(-1)?.packet).toContain("observed fact");
  expect(jobs.at(-1)?.packet).toContain("timeout");
});
