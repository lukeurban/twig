import { emitKeypressEvents } from "node:readline";
import { resolve } from "node:path";
import { loadConfig } from "./config.js";
import { addWorktree, listWorktrees, projectIdentifier, removeWorktree } from "./git.js";
import type { Worktree } from "./git.js";
import { readState } from "./state.js";
import { switchTo } from "./switch.js";
import { attachSession, isTmuxRunning } from "./tmux.js";

interface KeyPress {
  str: string | undefined;
  key: { name?: string; ctrl?: boolean; meta?: boolean };
}

/**
 * A single persistent `keypress` listener feeding an async queue, set up once
 * for the whole UI session. Both menu navigation and text prompts read from
 * this same queue instead of each spinning up their own `readline.Interface`
 * over stdin — opening/closing interfaces mid-session was found to leave
 * stdin in a state where the process could go idle while genuinely still
 * waiting on the next keystroke (readline unrefs its input on close).
 */
class KeyQueue {
  private queue: KeyPress[] = [];
  private waiting: Array<(k: KeyPress) => void> = [];

  push(k: KeyPress): void {
    const waiter = this.waiting.shift();
    if (waiter) waiter(k);
    else this.queue.push(k);
  }

  next(): Promise<KeyPress> {
    const k = this.queue.shift();
    if (k) return Promise.resolve(k);
    return new Promise((resolvePromise) => this.waiting.push(resolvePromise));
  }
}

function defaultWorktreeDir(root: string, project: string): string {
  return resolve(root, "..", `${project}-worktrees`);
}

function render(worktrees: Worktree[], cursor: number, activePath: string | null, project: string, message: string | null): void {
  console.clear();
  console.log(`twig — ${project}\n`);

  for (const [i, wt] of worktrees.entries()) {
    const isCursor = i === cursor;
    const isActive = wt.path === activePath;
    const marker = `${isCursor ? ">" : " "} ${isActive ? "●" : " "}`;
    const label = `${wt.branch ?? wt.head.slice(0, 7)}  ${wt.path}`;
    console.log(isCursor ? `\u001b[7m${marker} ${label}\u001b[0m` : `${marker} ${label}`);
  }

  console.log("\n[a] add  [s]/Enter switch  [d] delete  [↑/↓] move  [q] quit");
  if (message) console.log(`\n${message}`);
}

async function prompt(keys: KeyQueue, question: string): Promise<string> {
  process.stdout.write(question);
  let buffer = "";

  while (true) {
    const { str, key } = await keys.next();

    if (key.ctrl && key.name === "c") {
      process.stdout.write("\n");
      return "";
    }
    if (key.name === "return" || key.name === "enter") {
      process.stdout.write("\n");
      return buffer.trim();
    }
    if (key.name === "backspace") {
      if (buffer.length > 0) {
        buffer = buffer.slice(0, -1);
        process.stdout.write("\b \b");
      }
      continue;
    }
    if (str && !key.ctrl && !key.meta) {
      buffer += str;
      process.stdout.write(str);
    }
  }
}

function toAction(key: KeyPress): "quit" | "up" | "down" | "switch" | "add" | "delete" | null {
  if (key.key.ctrl && key.key.name === "c") return "quit";
  if (key.key.name === "up") return "up";
  if (key.key.name === "down") return "down";
  if (key.key.name === "return" || key.key.name === "enter") return "switch";
  switch (key.str) {
    case "q": return "quit";
    case "s": return "switch";
    case "a": return "add";
    case "d": return "delete";
    default: return null;
  }
}

export async function runUI(startDir: string = process.cwd()): Promise<void> {
  const { config, root } = loadConfig(startDir);
  const project = await projectIdentifier(root);

  let worktrees = await listWorktrees(root);
  let cursor = 0;
  let message: string | null = null;

  const keys = new KeyQueue();
  emitKeypressEvents(process.stdin);
  const canUseRawMode = Boolean(process.stdin.isTTY);
  if (canUseRawMode) process.stdin.setRawMode(true);
  process.stdin.on("keypress", (str: string | undefined, key: KeyPress["key"]) => keys.push({ str, key }));
  process.stdin.resume();

  try {
    while (true) {
      const state = await readState(root);
      const activePath = state?.worktree ?? null;

      cursor = Math.max(0, Math.min(cursor, worktrees.length - 1));
      render(worktrees, cursor, activePath, project, message);
      message = null;

      const action = toAction(await keys.next());

      if (action === "quit") {
        break;
      } else if (action === "up") {
        cursor = Math.max(0, cursor - 1);
      } else if (action === "down") {
        cursor = Math.min(worktrees.length - 1, cursor + 1);
      } else if (action === "switch") {
        const target = worktrees[cursor];
        if (!target) continue;
        console.clear();
        console.log(`Switching to ${target.path}...\n`);
        await switchTo({ configRoot: root, config, targetWorktree: target.path });
        if (!(await isTmuxRunning())) {
          await attachSession(project);
        }
        return;
      } else if (action === "add") {
        const branch = await prompt(keys, "New branch name: ");
        if (!branch) {
          message = "Add cancelled: no branch name given.";
          continue;
        }
        const worktreeDir = config.worktree_dir ? resolve(root, config.worktree_dir) : defaultWorktreeDir(root, project);
        const worktreePath = resolve(worktreeDir, branch);
        try {
          await addWorktree(root, worktreePath, branch);
          worktrees = await listWorktrees(root);
          cursor = worktrees.findIndex((wt) => wt.path === worktreePath);
          message = `Added worktree ${worktreePath}`;
        } catch (err) {
          message = `Failed to add worktree: ${(err as Error).message}`;
        }
      } else if (action === "delete") {
        const target = worktrees[cursor];
        if (!target) continue;
        if (target.path === activePath) {
          message = "Refusing to delete the currently active worktree.";
          continue;
        }
        const answer = await prompt(keys, `Delete worktree ${target.path}? [y/N] `);
        if (answer.toLowerCase() !== "y") {
          message = "Delete cancelled.";
          continue;
        }
        try {
          await removeWorktree(root, target.path);
          worktrees = await listWorktrees(root);
          message = `Deleted worktree ${target.path}`;
        } catch (err) {
          message = `Failed to delete worktree: ${(err as Error).message}`;
        }
      }
    }
  } finally {
    if (canUseRawMode) process.stdin.setRawMode(false);
    process.stdin.pause();
  }
}
