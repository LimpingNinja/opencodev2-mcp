import { z } from "zod";
import { SingleAgent } from "./agent-schema.ts";

const Key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/, "Use a short ASCII identifier");
const Target = z.union([Key, z.literal("$done"), z.literal("$fail")]);
const routes = z.record(Key, Target).refine(map => Object.keys(map).length > 0, "routes needs at least one outcome");
const common = {
  id: Key,
  next: Target.optional(),
  max_visits: z.number().int().positive().optional(),
  on_exhausted: Target.optional(),
  on_error: Target.optional(),
};
const prompt = z.string().trim().min(1);
const context = { prompt, include: z.array(Key).optional() };
const job = { agent: SingleAgent, workdir: z.string().min(1).optional() };
const Step = z.discriminatedUnion("type", [
  z.strictObject({ ...common, ...context, ...job, type: z.literal("agent"), routes: routes.optional() }),
  z.strictObject({ ...common, ...context, type: z.literal("input"), routes: routes.optional() }),
  z.strictObject({ ...common, type: z.literal("wait"), seconds: z.number().nonnegative() }),
  z.strictObject({ ...common, ...context, type: z.literal("parallel"),
    jobs: z.array(z.strictObject({ ...job, id: Key, prompt })).min(1) }),
]);

export const Ruleset = z.strictObject({
  version: z.literal(1), name: z.string().trim().min(1), start: Key.optional(), steps: z.array(Step).min(1),
}).superRefine((rules, ctx) => {
  const ids = new Set(rules.steps.map(step => step.id));
  const problem = (message: string) => ctx.addIssue({ code: "custom", message });
  if (ids.size !== rules.steps.length) problem("Each step needs a unique id");
  if (rules.start && !ids.has(rules.start)) problem(`Unknown start step: ${rules.start}`);
  for (const step of rules.steps) {
    const choices = "routes" in step && step.routes ? Object.values(step.routes) : [];
    if (choices.length && step.next) problem(`${step.id}: choose either routes or next`);
    for (const target of [...choices, step.next, step.on_exhausted, step.on_error]) {
      if (target && target !== "$done" && target !== "$fail" && !ids.has(target)) problem(`${step.id}: unknown target ${target}`);
    }
    if ("include" in step) for (const id of step.include ?? []) {
      if (!ids.has(id)) problem(`${step.id}: unknown include step ${id}`);
    }
    if (step.type === "parallel" && new Set(step.jobs.map(j => j.id)).size !== step.jobs.length)
      problem(`${step.id}: each parallel job needs a unique id`);
  }
  // Visit limits bound execution. A cycle made solely of exhausted redirects
  // would never run a step or consume another visit.
  const limits = new Map(rules.steps.map(s => [s.id, s.on_exhausted]));
  const checked = new Set<string>();
  for (const step of rules.steps) {
    const path = new Set<string>();
    let id: string | undefined = step.id;
    while (id && limits.has(id) && !checked.has(id)) {
      if (path.has(id)) { problem(`Cycle in on_exhausted transitions at ${id}`); break; }
      path.add(id);
      id = limits.get(id);
    }
    for (const visited of path) checked.add(visited);
  }
});
export type Rules = z.infer<typeof Ruleset>;
export type WorkflowStep = z.infer<typeof Step>;
export type TaskRef = { task_id: string; panel_id: string; name: string };
export type Attempt = {
  number: number; step: string; visit: number; type: WorkflowStep["type"];
  status: "running" | "completed" | "failed" | "cancelled";
  started_at: string; finished_at?: string; tasks: TaskRef[]; outcome?: string; next?: string; error?: string;
};
export type WorkflowState = {
  workflow_id: string; name: string; workdir: string; created_at: string; updated_at: string; pid?: number;
  status: "starting" | "running" | "waiting" | "paused" | "completed" | "failed" | "cancelled" | "interrupted";
  step?: string; error?: string; attempts: Attempt[];
  exhausted: { step: string; next: string; after_attempt: number }[];
  waiting?: { type: "input" | "wait"; attempt: number; prompt?: string; choices?: string[]; until?: string };
};
export const finished = (s: WorkflowState["status"]) => ["completed", "failed", "cancelled", "interrupted"].includes(s);

export function selectStep(rules: Rules, state: WorkflowState, target: string): string {
  const skipped = new Set<string>();
  while (target !== "$done" && target !== "$fail") {
    const step = rules.steps.find(s => s.id === target)!;
    const visits = state.attempts.filter(a => a.step === step.id).length;
    if (visits < (step.max_visits ?? 1)) break;
    if (skipped.has(target)) throw new Error(`Cycle in on_exhausted transitions at ${target}`);
    skipped.add(target);
    target = step.on_exhausted ?? "$fail";
    if (!state.exhausted.some(e => e.step === step.id && e.after_attempt === state.attempts.length))
      state.exhausted.push({ step: step.id, next: target, after_attempt: state.attempts.length });
  }
  return target;
}

export function nextStep(rules: Rules, step: WorkflowStep, outcome?: string) {
  if ("routes" in step && step.routes) {
    if (!outcome || !Object.hasOwn(step.routes, outcome)) throw new Error(`${step.id} requires one of: ${Object.keys(step.routes).join(", ")}`);
    return step.routes[outcome]!;
  }
  return step.next ?? rules.steps[rules.steps.indexOf(step) + 1]?.id ?? "$done";
}

export function agentOutcome(text: string): string | undefined {
  return /^OUTCOME: ([a-zA-Z0-9][a-zA-Z0-9_.-]{0,79})$/.exec(text.trimEnd().split(/\r?\n/).at(-1) ?? "")?.[1];
}

export function makePacket(packet: string, step: Exclude<WorkflowStep, { type: "wait" }>,
  history: Attempt[], readResult: (n: number) => string) {
  const previous = history.findLast(a => a.finished_at && a.type !== "wait");
  const sources = new Set<Attempt>(previous ? [previous] : []);
  for (const id of step.include ?? []) {
    const source = history.findLast(a => a.step === id && a.finished_at);
    if (!source) throw new Error(`${step.id} needs a previous result from ${id}`);
    sources.add(source);
  }
  const parts = [`Assignment\n${packet}`];
  for (const source of sources) parts.push(`Result from ${source.step}, visit ${source.visit}\n${readResult(source.number)}`);
  parts.push(`Current step\n${step.prompt}`);
  if (step.type === "agent" && step.routes) {
    parts.push(`End your reply with one line in the form OUTCOME: key. Choose the key from ${Object.keys(step.routes).join(", ")}.`);
  }
  return parts.join("\n\n");
}
