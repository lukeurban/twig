import { execa } from "execa";

export interface Worktree {
  path: string;
  branch: string | null;
  head: string;
  isCurrent: boolean;
  isBare: boolean;
  isLocked: boolean;
}

/** Absolute path to the `.git` dir shared by every worktree of this project. */
export async function gitCommonDir(cwd: string): Promise<string> {
  const { stdout } = await execa("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd });
  return stdout.trim();
}

/** Absolute path to `cwd`'s own `.git` dir (per-worktree: `<common>/worktrees/<name>` for linked worktrees). */
export async function gitDir(cwd: string): Promise<string> {
  const { stdout } = await execa("git", ["rev-parse", "--path-format=absolute", "--git-dir"], { cwd });
  return stdout.trim();
}

/** Absolute path to the top-level working directory of the current worktree. */
export async function repoRoot(cwd: string): Promise<string> {
  const { stdout } = await execa("git", ["rev-parse", "--show-toplevel"], { cwd });
  return stdout.trim();
}

export async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const { stdout } = await execa("git", ["worktree", "list", "--porcelain"], { cwd });
  return parseWorktreeList(stdout);
}

export function parseWorktreeList(porcelain: string): Worktree[] {
  const worktrees: Worktree[] = [];
  let current: Partial<Worktree> | null = null;

  const flush = () => {
    if (current?.path) {
      worktrees.push({
        path: current.path,
        branch: current.branch ?? null,
        head: current.head ?? "",
        isCurrent: false,
        isBare: current.isBare ?? false,
        isLocked: current.isLocked ?? false,
      });
    }
    current = null;
  };

  for (const line of porcelain.split("\n")) {
    if (line === "") {
      flush();
      continue;
    }
    const [key, ...rest] = line.split(" ");
    const value = rest.join(" ");
    if (key === "worktree") {
      flush();
      current = { path: value };
    } else if (key === "HEAD") {
      if (current) current.head = value;
    } else if (key === "branch") {
      if (current) current.branch = value.replace(/^refs\/heads\//, "");
    } else if (key === "bare") {
      if (current) current.isBare = true;
    } else if (key === "locked") {
      if (current) current.isLocked = true;
    }
  }
  flush();

  return worktrees;
}

export async function addWorktree(cwd: string, worktreePath: string, branch: string): Promise<void> {
  await execa("git", ["worktree", "add", worktreePath, "-b", branch], { cwd });
}

export async function removeWorktree(cwd: string, worktreePath: string, force = false): Promise<void> {
  const args = ["worktree", "remove", worktreePath];
  if (force) args.push("--force");
  await execa("git", args, { cwd });
}

/** Repo-root-relative project name, derived from the common `.git` dir's parent. */
export async function projectIdentifier(cwd: string): Promise<string> {
  const commonDir = await gitCommonDir(cwd);
  const repoRoot = commonDir.endsWith("/.git") ? commonDir.slice(0, -"/.git".length) : commonDir;
  return repoRoot.split("/").filter(Boolean).pop() ?? repoRoot;
}
