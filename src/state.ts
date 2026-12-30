import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { gitCommonDir } from "./git.js";

const STATE_FILENAME = "twig-state.json";

export interface TwigState {
  project: string;
  worktree: string;
  windowId: string;
}

async function statePath(cwd: string): Promise<string> {
  return join(await gitCommonDir(cwd), STATE_FILENAME);
}

export async function readState(cwd: string): Promise<TwigState | null> {
  let raw: string;
  try {
    raw = await readFile(await statePath(cwd), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }

  const parsed: unknown = JSON.parse(raw);
  if (!isTwigState(parsed)) {
    throw new Error(`${await statePath(cwd)}: malformed state file`);
  }
  return parsed;
}

export async function writeState(cwd: string, state: TwigState): Promise<void> {
  await writeFile(await statePath(cwd), JSON.stringify(state, null, 2) + "\n", "utf8");
}

export async function clearState(cwd: string): Promise<void> {
  await rm(await statePath(cwd), { force: true });
}

function isTwigState(value: unknown): value is TwigState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.project === "string" && typeof v.worktree === "string" && typeof v.windowId === "string";
}
