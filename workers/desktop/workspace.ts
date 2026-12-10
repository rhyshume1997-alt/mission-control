import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { creativeBriefPrefix } from "../../src/lib/mission/workspace/creative.ts";
import { resumableExecutors, type Job } from "../../src/lib/mission/workers/protocol.ts";
import type { WorkerConfig } from "./config.ts";
import { isInsideOrSame, resolveInside } from "./config.ts";
import { runQuick } from "./process.ts";

/**
 * Each job gets its own folder under the worker's data folder, scoped by project:
 *   jobs/<project>/<task>/out       files the job hands back (the only place artefacts are read from)
 *   jobs/<project>/<task>/tmp       TEMP and TMP for the child
 *   jobs/<project>/<task>/sandbox   working folder for jobs without a repository
 *   jobs/<project>/<task>/worktree  a git worktree on branch mission/<task>, for jobs on an approved repository
 * The folder is per task, not per attempt, so an interrupted Claude Code session can resume in the same place.
 */
export type JobDirs = { root: string; out: string; tmp: string; sandbox: string; worktree: string };

export function jobDirs(dataDir: string, job: Pick<Job, "taskId" | "workspace">): JobDirs {
  const root = resolveInside(dataDir, "jobs", job.workspace.project, job.taskId);
  const dirs = { root, out: resolveInside(root, "out"), tmp: resolveInside(root, "tmp"), sandbox: resolveInside(root, "sandbox"), worktree: resolveInside(root, "worktree") };
  for (const d of [dirs.out, dirs.tmp, dirs.sandbox]) mkdirSync(d, { recursive: true });
  return dirs;
}

export class WorkspaceError extends Error {}

/**
 * Creates (or reuses) the job's worktree on a new branch. Never pushes, never touches the main checkout's branch.
 * Returns null for jobs without a repository.
 */
export async function prepareWorktree(config: WorkerConfig, job: Job, dirs: JobDirs, env: Record<string, string>): Promise<string | null> {
  const repoId = job.workspace.repo;
  if (!repoId) return null;
  const repo = config.repos[repoId];
  if (!repo) throw new WorkspaceError(`repository ${repoId} is not approved on this worker`);
  if (!repo.projects.includes(job.workspace.project)) throw new WorkspaceError(`repository ${repoId} is not approved for project ${job.workspace.project}`);
  if (existsSync(resolveInside(dirs.worktree, ".git"))) return dirs.worktree;
  const branch = `mission/${job.taskId}`;
  const exists = await runQuick("git", ["-C", repo.path, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], dirs.tmp, env);
  const args = exists
    ? ["-C", repo.path, "worktree", "add", "--", dirs.worktree, branch]
    : ["-C", repo.path, "worktree", "add", "-b", branch, "--", dirs.worktree, job.workspace.baseBranch ?? "HEAD"];
  const made = await runQuick("git", args, dirs.tmp, env, 120_000);
  if (made === null) throw new WorkspaceError("could not create the job's git worktree");
  return dirs.worktree;
}

/**
 * The stable working folder for a relay job in an Ozo project: sessions/<tool>/<project key> under the worker's data folder.
 * Only read-only and research jobs with no repository get one (the job protocol refuses a key on any other job), and only
 * for tools that can continue a session. The key is the host's own project id and is checked again here; the path is
 * resolved inside the data folder and refused if it would leave it. `existed` is whether the folder was already there.
 */
export function stableSessionDir(dataDir: string, job: Pick<Job, "executor" | "sessionKey" | "workspace" | "profile">): { dir: string; existed: boolean } | null {
  if (!job.sessionKey || job.workspace.repo !== null || job.profile === "develop" || !resumableExecutors.includes(job.executor)) return null;
  if (!/^[A-Za-z0-9-]{8,64}$/.test(job.sessionKey)) return null;
  const dir = resolveInside(dataDir, "sessions", job.executor, job.sessionKey);
  const existed = existsSync(dir);
  mkdirSync(dir, { recursive: true });
  return { dir, existed };
}

/** What a creative job runs with. Everything here is derived from the worker's own configuration, never from the job. */
export type CreativeRun = {
  /** The owner's video project, as the real path of the configured folder. Claude Code's working folder, so its CLAUDE.md and tool setup apply. */
  project: string;
  /** The new dated subfolder inside the project: the only place the job may write. */
  work: string;
  subfolder: string;
  /** Media folders the job may read and never edit. Only those that exist. */
  readOnlyDirs: string[];
  mcpServer: string;
  extraTools: string[];
  renders: boolean;
};

const two = (n: number) => String(n).padStart(2, "0");
/** The local date as YYYY-MM-DD. */
export const dateStamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/**
 * Checks a creative job and prepares its folders. Refuses (WorkspaceError, never retried) unless: the worker has a creative
 * workspace configured; the job is Claude Code at develop access with no repository; the prompt still holds Ozo's fixed rules;
 * the configured folder exists and is a folder. The dated subfolder is resolved inside the project's real path, and the real
 * path of the created folder is checked again so a link in its place cannot lead out of the project.
 */
export function creativeRun(config: WorkerConfig, job: Pick<Job, "executor" | "profile" | "taskId" | "prompt" | "workspace">, now = new Date()): CreativeRun {
  const creative = job.workspace.creative;
  if (!creative) throw new WorkspaceError("this is not creative work");
  const c = config.creativeWorkspace;
  if (!c) throw new WorkspaceError("this worker has no creative workspace set, so it will not do creative work");
  if (job.executor !== "claude_code" || job.profile !== "develop" || job.workspace.repo !== null) throw new WorkspaceError("creative work runs only as Claude Code with development access and no repository");
  if (!job.prompt.includes(creativeBriefPrefix)) throw new WorkspaceError("the creative brief does not carry Ozo's fixed rules, so it was not started");
  let project: string;
  try {
    if (!statSync(c.path).isDirectory()) throw new Error("not a folder");
    project = realpathSync(c.path);
  } catch {
    throw new WorkspaceError("the creative workspace folder does not exist on this computer");
  }
  const subfolder = `ozo-${dateStamp(now)}-${job.taskId}`;
  const work = resolveInside(project, subfolder);
  mkdirSync(work, { recursive: true });
  if (lstatSync(work).isSymbolicLink() || !isInsideOrSame(project, realpathSync(work))) throw new WorkspaceError("the working subfolder is not inside the creative workspace");
  const readOnlyDirs: string[] = [];
  for (const d of c.readOnlyDirs) {
    try { if (statSync(d).isDirectory()) readOnlyDirs.push(realpathSync(d)); } catch { /* a folder that is not there cannot be read, and is simply not added */ }
  }
  return { project, work, subfolder, readOnlyDirs, mcpServer: c.mcpServer, extraTools: c.allowedTools, renders: creative.renders };
}

/**
 * The files in a creative job's working subfolder, as full paths with sizes: a plain record of what was made, so the owner can
 * pass it on. Nothing is copied or read. Links are not followed. At most `limit` files are listed.
 */
export function listCreativeFiles(work: string, limit = 60): { files: { path: string; bytes: number }[]; more: number } {
  const files: { path: string; bytes: number }[] = [];
  let more = 0;
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const name of names) {
      const full = join(dir, name);
      let st;
      try { st = lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (depth < 6) walk(full, depth + 1); continue; }
      if (files.length < limit) files.push({ path: full, bytes: st.size }); else more += 1;
    }
  };
  walk(work, 0);
  return { files, more };
}

/** The note put in front of a creative job's reply: where the work is, and every file in it, by path. */
export function creativeFilesNote(run: Pick<CreativeRun, "work" | "subfolder">): string {
  const { files, more } = listCreativeFiles(run.work);
  const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
  return [
    `Worked in \`${run.subfolder}\` inside the creative project, on the desktop. Nothing was copied to Mission Control.`,
    files.length ? `Files there now (${files.length + more}):` : "No files were left in that folder.",
    ...files.map((f) => `- ${f.path} (${kb(f.bytes)})`),
    ...(more ? [`- and ${more} more`] : []),
    "",
    "---",
    "",
  ].join(String.fromCharCode(10));
}
