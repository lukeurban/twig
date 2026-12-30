import { access, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { execa } from "execa";
import type { CommandEntry, TwigConfig } from "./config.js";
import { resolveCwd } from "./config.js";
import { gitDir, projectIdentifier } from "./git.js";
import { clearState, readState, writeState } from "./state.js";
import type { TwigState } from "./state.js";
import { buildWindow, isTmuxRunning, killWindow, selectWindow, switchClient } from "./tmux.js";
import type { PaneSpec } from "./tmux.js";

const GLOBAL_MARKER_FILENAME = "twig-global-done";

export interface SwitchContext {
  /** Any path inside the project; used to resolve the shared git dir and project id. */
  configRoot: string;
  config: TwigConfig;
  /** Absolute path of the worktree being switched into. */
  targetWorktree: string;
}

export interface SwitchResult {
  windowId: string;
}

async function runCommandList(entries: CommandEntry[] | undefined, worktreeRoot: string): Promise<void> {
  for (const entry of entries ?? []) {
    await execa(entry.cmd, {
      cwd: resolveCwd(worktreeRoot, entry.cwd),
      shell: true,
      stdio: "inherit",
    });
  }
}

async function hasRunGlobal(worktree: string): Promise<boolean> {
  try {
    await access(join(await gitDir(worktree), GLOBAL_MARKER_FILENAME));
    return true;
  } catch {
    return false;
  }
}

async function markGlobalRun(worktree: string): Promise<void> {
  await writeFile(join(await gitDir(worktree), GLOBAL_MARKER_FILENAME), "", "utf8");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** The command that re-launches twig itself, matching however the current process was invoked. */
function reExecCommand(): string {
  return process.argv.slice(0, 2).map(shellQuote).join(" ");
}

/**
 * Runs stop -> global (once per worktree) -> start -> builds the new window
 * -> focuses it -> persists state -> kills the old window last, since the
 * command that triggered the switch may itself be running in the pane being
 * destroyed.
 */
export async function switchTo(ctx: SwitchContext): Promise<SwitchResult> {
  const { configRoot, config, targetWorktree } = ctx;

  const session = await projectIdentifier(configRoot);
  const previous = await readState(configRoot);

  if (previous) {
    await runCommandList(config.stop, previous.worktree);
  }

  if (!(await hasRunGlobal(targetWorktree))) {
    await runCommandList(config.global, targetWorktree);
    await markGlobalRun(targetWorktree);
  }

  await runCommandList(config.start, targetWorktree);

  const panes: PaneSpec[] = config.panes.map((pane) => ({
    name: pane.name,
    cwd: resolveCwd(targetWorktree, pane.cwd),
    cmd: pane.cmd,
  }));

  const built = await buildWindow({
    session,
    windowName: basename(targetWorktree),
    panes,
    maxCols: config.layout?.max_cols ?? 3,
    controlPaneCwd: targetWorktree,
    controlPaneCmd: reExecCommand(),
  });

  await selectWindow(built.windowId);
  if (await isTmuxRunning()) {
    await switchClient(built.windowId);
  }
  await writeState(configRoot, { project: session, worktree: targetWorktree, windowId: built.windowId });

  if (previous && previous.windowId !== built.windowId) {
    await killWindow(previous.windowId);
  }

  return { windowId: built.windowId };
}

/**
 * Stops whatever's currently active for this project: runs `stop`, kills its
 * window, and clears state. Returns the state that was stopped, or `null` if
 * nothing was active.
 */
export async function stopActive(configRoot: string, config: TwigConfig): Promise<TwigState | null> {
  const previous = await readState(configRoot);
  if (!previous) return null;

  await runCommandList(config.stop, previous.worktree);
  await killWindow(previous.windowId);
  await clearState(configRoot);

  return previous;
}
