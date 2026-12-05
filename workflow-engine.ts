import { resolve } from "node:path";
import type { Agent } from "./agent-schema.ts";
import { agentOutcome, finished, makePacket, nextStep, selectStep, type Attempt, type TaskRef, type WorkflowStep } from "./workflow-rules.ts";
import { pidAlive } from "./state-files.ts";
import { WorkflowStore, type Request } from "./workflow-store.ts";

export type WorkflowJob = { id: string; agent: Agent; workdir: string; packet: string };
export type Workers = {
  launch(jobs: WorkflowJob[], workdir: string, stall: number, assigned: (tasks: TaskRef[]) => void): Promise<void>;
  inspect(id: string): { live: boolean; pid?: number; status?: string; turn?: number; last_error?: string } | undefined;
  output(id: string): string;
  stop(id: string): Promise<boolean>;
};
const message = (err: unknown) => err instanceof Error ? err.message : String(err);
class Cancelled extends Error {}
class UnconfirmedStop extends Error {}
class UnconfirmedLaunch extends Error {}

export async function driveWorkflow(store: WorkflowStore, workers: Workers, pollMs = 250) {
  const request = store.read<Request>("request.json");
  const { rules } = request;
  // Concurrent recovery requests may start contenders. Exactly one publishes the next claim.
  const generation = store.latest("driver");
  if (generation && pidAlive(store.read<number>(`driver-${generation}.json`))) return;
  if (!store.publish(`driver-${generation + 1}.json`, process.pid)) return;
  // A contender could have finished between the first read and our claim.
  const state = store.state();
  if (finished(state.status) && state.status !== "interrupted") return;
  const recoveredAttempt = state.attempts.findLast(a => a.status === "running" && a.tasks.length);
  state.pid = process.pid;
  delete state.error;
  state.status = state.waiting ? "waiting" : "running";
  store.save(state);
  let current: Attempt | undefined;

  function checkControl() {
    const { action } = store.controlState();
    if (action === "cancel") throw new Cancelled("Cancellation requested");
    return action;
  }
  async function boundary() {
    while (checkControl() === "pause") {
      if (state.status !== "paused") { state.status = "paused"; store.save(state); }
      await Bun.sleep(pollMs);
    }
    if (state.status === "paused") { state.status = state.waiting ? "waiting" : "running"; store.save(state); }
  }
  async function stopWorkers(attempt: Attempt) {
    const stops = await Promise.allSettled(attempt.tasks.map(async t => {
      const task = workers.inspect(t.task_id);
      if (attempt === recoveredAttempt && !task?.pid) throw new UnconfirmedLaunch(`Cannot confirm launch or stop for ${t.task_id}. Inspect its panel manifest.`);
      if (task?.live && !await workers.stop(t.task_id)) throw new Error(t.task_id);
    }));
    for (const r of stops) if (r.status === "rejected" && r.reason instanceof UnconfirmedLaunch) throw r.reason;
    if (stops.some(r => r.status === "rejected")) throw new UnconfirmedStop("Could not confirm all workers stopped. Check this attempt's task IDs.");
  }
  async function execute(step: WorkflowStep, attempt: Attempt): Promise<{ text: string; outcome?: string }> {
    if (step.type === "wait") {
      const until = Date.parse(attempt.started_at) + step.seconds * 1000;
      state.waiting = { type: "wait", attempt: attempt.number, until: new Date(until).toISOString() };
      state.status = "waiting"; store.save(state);
      do { await boundary(); if (Date.now() >= until) break; await Bun.sleep(pollMs); } while (true);
      return { text: `Waited until ${state.waiting.until}` };
    }
    const packet = makePacket(request.packet, step, state.attempts, n => store.result(n));
    if (step.type === "input") {
      state.waiting = { type: "input", attempt: attempt.number, prompt: packet,
        choices: step.routes ? Object.keys(step.routes) : undefined };
      state.status = "waiting"; store.save(state);
      for (;;) {
        await boundary();
        const reply = store.readAnswer(attempt.number);
        if (reply) return { text: reply.answer, outcome: reply.outcome };
        await Bun.sleep(pollMs);
      }
    }
    const jobs: WorkflowJob[] = step.type === "parallel" ? step.jobs.map(job => ({
      id: job.id, agent: job.agent, workdir: resolve(request.workdir, job.workdir ?? "."),
      packet: `${packet}\n\nYour job (${job.id})\n${job.prompt}`,
    })) : [{ id: step.id, agent: step.agent, workdir: resolve(request.workdir, step.workdir ?? "."), packet }];
    try {
      if (!attempt.tasks.length) {
        await workers.launch(jobs, request.workdir, request.stall_secs, tasks => {
          attempt.tasks = tasks;
          store.save(state);
        });
      } else if (attempt.tasks.some(t => !workers.inspect(t.task_id)?.pid)) {
        throw new UnconfirmedLaunch("A task ID was assigned before the previous driver stopped, but its PID is unknown. Inspect the task and panel manifest. Recovery will not launch a duplicate.");
      }
      for (;;) {
        checkControl();
        const snapshots = attempt.tasks.map(t => workers.inspect(t.task_id));
        if (snapshots.every(t => !t?.live)) {
          let failed = false;
          const results = attempt.tasks.map((t, i) => {
            const snap = snapshots[i];
            if (snap?.status !== "idle" || snap.turn !== 1) {
              failed = true;
              return `${t.task_id}: ${snap?.last_error ?? snap?.status ?? "worker exited before its first turn"}`;
            }
            return workers.output(t.task_id);
          });
          if (!results.length) throw new Error("No workers were assigned");
          const text = step.type === "parallel" ? results.map((body, i) => `Job ${jobs[i]!.id}\n${body}`).join("\n\n") : results[0]!;
          if (failed) throw new Error(text);
          return { text, outcome: step.type === "agent" && step.routes ? agentOutcome(text) : undefined };
        }
        await Bun.sleep(pollMs);
      }
    } catch (err) {
      if (err instanceof UnconfirmedLaunch) throw err;
      await stopWorkers(attempt);
      throw err;
    }
  }
  const last = state.attempts.at(-1);
  let pending = last?.status === "running" ? last : undefined;
  current = last;
  let target = pending?.step ?? last?.next ?? rules.start ?? rules.steps[0]!.id;
  try {
    for (;;) {
      checkControl();
      if (!pending) target = selectStep(rules, state, target);
      if (target === "$done" || target === "$fail") {
        state.status = target === "$done" ? "completed" : "failed";
        if (target === "$fail") {
          const limit = state.exhausted.at(-1);
          state.error = limit?.after_attempt === state.attempts.length && limit.next === "$fail"
            ? `Visit limit reached for ${limit.step}` : current?.error ?? `Rules selected $fail after ${current?.step ?? "start"}`;
        }
        break;
      }
      state.step = target;
      if (!pending?.tasks.length) await boundary();
      const step = rules.steps.find(s => s.id === target)!;
      current = pending ?? { number: state.attempts.length + 1, step: step.id, type: step.type, status: "running",
        visit: state.attempts.filter(a => a.step === step.id).length + 1, tasks: [], started_at: new Date().toISOString() };
      if (!pending) state.attempts.push(current);
      pending = undefined;
      state.status = "running"; store.save(state);
      let output = "";
      try {
        const result = await execute(step, current);
        output = result.text;
        current.outcome = result.outcome;
        target = nextStep(rules, step, result.outcome);
        current.status = "completed";
      } catch (err) {
        if (err instanceof Cancelled || err instanceof UnconfirmedStop || err instanceof UnconfirmedLaunch) throw err;
        current.error = message(err);
        current.status = "failed";
        output = [output, current.error].filter(Boolean).join("\n\n");
        target = step.on_error ?? "$fail";
      }
      store.write(`result-${current.number}.json`, output);
      current.finished_at = new Date().toISOString();
      current.next = target;
      delete state.waiting;
      state.status = "running"; store.save(state);
    }
  } catch (err) {
    if (err instanceof Cancelled && current?.status === "running") {
      try { await stopWorkers(current); } catch (cause) { err = cause; }
    }
    state.error = message(err);
    state.status = err instanceof Cancelled ? "cancelled" : err instanceof UnconfirmedLaunch ? "interrupted" : "failed";
    if (current?.status === "running" && state.status !== "interrupted") {
      current.status = state.status;
      current.error = state.error;
      current.finished_at = new Date().toISOString();
      store.write(`result-${current.number}.json`, state.error);
    }
  }
  delete state.waiting;
  store.save(state);
}
