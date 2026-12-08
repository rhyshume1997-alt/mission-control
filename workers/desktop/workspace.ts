import { existsSync, mkdirSync } from "node:fs";
import { resumableExecutors, type Job } from "../../src/lib/mission/workers/protocol.ts";
import type { WorkerConfig } from "./config.ts";
import { resolveInside } from "./config.ts";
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
