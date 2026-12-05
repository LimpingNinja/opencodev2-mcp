import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { isValidMemberName } from "./contracts.ts";
import { confinedPath, pidAlive, writeAtomicJSON } from "./state-files.ts";
import { Ruleset, finished, type Rules, type WorkflowState } from "./workflow-rules.ts";

export const WorkflowID = z.string().regex(/^wf-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
export const RuleSource = z.union([Ruleset, z.string().refine(isValidMemberName, "Use a workflow file name without its .json extension")]);
export const defaultRoot = join(homedir(), ".opencodev2-mcp", "workflows");
export type Request = { rules: Rules; packet: string; workdir: string; stall_secs: number };
export type Answer = { answer: string; outcome?: string };
export type Control = "pause" | "resume" | "cancel";

function ruleDirectories(workdir: string) {
  if (!isAbsolute(workdir) || !statSync(workdir).isDirectory()) throw new Error("workdir must be an existing absolute directory");
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return [confinedPath(workdir, ".opencode", "workflows"),
    ...(existsSync(config) ? [confinedPath(config, "opencode", "workflows")] : [])];
}
export function catalog(workdir: string) {
  const files = new Map<string, string>();
  for (const dir of ruleDirectories(workdir)) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name.slice(0, -5);
      if (entry.isFile() && entry.name.endsWith(".json") && isValidMemberName(name) && !files.has(name))
        files.set(name, confinedPath(dir, entry.name));
    }
  }
  return Array.from(files, ([name, path]) => ({ name, path })).sort((a, b) => a.name.localeCompare(b.name));
}
export function loadRules(source: z.infer<typeof RuleSource>, workdir: string): Rules {
  if (!isAbsolute(workdir) || !statSync(workdir).isDirectory()) throw new Error("workdir must be an existing absolute directory");
  if (typeof source !== "string") return Ruleset.parse(source);
  if (!isValidMemberName(source)) throw new Error("Invalid workflow name");
  const filename = source + ".json";
  const path = ruleDirectories(workdir).filter(existsSync).map(dir => confinedPath(dir, filename)).find(existsSync);
  if (!path) throw new Error(`Unknown workflow ${source}. Use workflow_catalog in ${workdir} to list saved rulesets.`);
  return Ruleset.parse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
}

export class WorkflowStore {
  constructor(readonly id: string, readonly root = defaultRoot) { WorkflowID.parse(id); }
  path(...parts: string[]) { return confinedPath(this.root, this.id, ...parts); }
  read<T>(file: string): T { return JSON.parse(readFileSync(this.path(file), "utf8")); }
  write(file: string, value: unknown) {
    writeAtomicJSON(this.path(file), this.path(`.write-${randomUUID()}.tmp`), value);
  }
  // A complete command becomes visible to every MCP process at the same instant.
  publish(file: string, value: unknown) {
    const tmp = this.path(`.command-${randomUUID()}.tmp`);
    try {
      writeFileSync(tmp, JSON.stringify(value), { flag: "wx" });
      try { linkSync(tmp, this.path(file)); return true; }
      catch (err) { if ((err as NodeJS.ErrnoException).code === "EEXIST") return false; throw err; }
    } finally { rmSync(tmp, { force: true }); }
  }
  state() { return this.read<WorkflowState>("state.json"); }
  save(state: WorkflowState) {
    state.updated_at = new Date().toISOString();
    this.write("state.json", state);
  }
  snapshot() {
    const state = this.state();
    if (!finished(state.status)) {
      const generation = this.latest("driver");
      const pid = generation ? this.read<number>(`driver-${generation}.json`) : state.pid;
      if (pid ? !pidAlive(pid) : Date.now() - Date.parse(state.created_at) > 10_000) {
        state.status = "interrupted";
        state.error = "Workflow driver stopped. Resume to recover its recorded attempt.";
      }
    }
    return state;
  }
  result(attempt: number) { return this.read<string>(`result-${attempt}.json`); }
  readAnswer(attempt: number) {
    const file = `answer-${attempt}.json`;
    return existsSync(this.path(file)) ? this.read<Answer>(file) : undefined;
  }
  answer(attempt: number, reply: Answer) {
    const existing = this.readAnswer(attempt);
    if (!existing) {
      const state = this.snapshot();
      const gate = state.waiting;
      if (finished(state.status) || this.controlState().action === "cancel" || gate?.type !== "input" || gate.attempt !== attempt)
        throw new Error("This attempt is not waiting for input");
      if (gate.choices ? !gate.choices.includes(reply.outcome ?? "") : reply.outcome !== undefined)
        throw new Error(`Expected ${gate.choices?.join(", ") ?? "an answer without an outcome"}`);
      if (this.publish(`answer-${attempt}.json`, reply)) return;
    }
    const saved = existing ?? this.readAnswer(attempt)!;
    if (saved.answer !== reply.answer || saved.outcome !== reply.outcome) throw new Error("This attempt already has a different answer");
  }
  latest(kind: "driver" | "control") {
    const pattern = new RegExp(`^${kind}-(\\d+)\\.json$`);
    return readdirSync(this.path()).reduce((highest, name) => {
      const match = pattern.exec(name);
      return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0);
  }
  controlState() {
    const seq = this.latest("control");
    return { seq, action: seq ? this.read<Control>(`control-${seq}.json`) : "resume" as Control };
  }
  control(action: Control) {
    for (;;) {
      const current = this.controlState();
      const status = this.snapshot().status;
      if (status === "cancelled" && action === "cancel") return current;
      if (finished(status) && status !== "interrupted") throw new Error("Workflow has finished");
      if (current.action === action) return current;
      if (current.action === "cancel") throw new Error("Cancellation was already requested");
      if (this.publish(`control-${current.seq + 1}.json`, action)) return { seq: current.seq + 1, action };
    }
  }
  static create(request: Request, root = defaultRoot) {
    mkdirSync(root, { recursive: true });
    const store = new WorkflowStore(`wf-${randomUUID()}`, root);
    mkdirSync(store.path());
    const now = new Date().toISOString();
    const state: WorkflowState = { workflow_id: store.id, name: request.rules.name, workdir: request.workdir,
      created_at: now, updated_at: now, status: "starting", attempts: [], exhausted: [] };
    store.write("request.json", request);
    store.save(state);
    return store;
  }
}
