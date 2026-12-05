import { lstatSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Check containment and reject existing symlinks, including leaf files, before I/O. */
export function confinedPath(root: string, ...parts: string[]): string {
  const base = realpathSync(root);
  const path = resolve(base, ...parts);
  const rel = relative(base, path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`refusing path outside ${root}: ${path}`);
  }
  let current = base;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`refusing symlink: ${current}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw error;
    }
  }
  return path;
}

export function writeAtomicJSON(path: string, tmp: string, value: unknown) {
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 1), { flag: "wx" });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function pidAlive(pid: number | undefined): boolean {
  if (!Number.isSafeInteger(pid) || !pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM (and other unknown failures) do not prove that a process has stopped.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
