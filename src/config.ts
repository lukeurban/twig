import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { load as parseYaml } from "js-yaml";

export const CONFIG_FILENAME = ".twig-config.yml";

export interface CommandEntry {
  cwd?: string;
  cmd: string;
}

export interface PaneEntry {
  name: string;
  cwd?: string;
  cmd: string;
}

export interface ReadyEntry {
  name: string;
  cwd?: string;
  wait: string;
}

export interface TwigConfig {
  layout?: {
    max_cols?: number;
  };
  worktree_dir?: string;
  global?: CommandEntry[];
  stop?: CommandEntry[];
  start?: CommandEntry[];
  panes: PaneEntry[];
  ready?: ReadyEntry[];
}

export interface LoadedConfig {
  config: TwigConfig;
  /** Directory containing .twig-config.yml; treated as the project/repo root. */
  root: string;
  path: string;
}

export function findConfigFile(startDir: string): string | null {
  let dir = resolve(startDir);
  while (true) {
    const candidate = join(dir, CONFIG_FILENAME);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function loadConfig(startDir: string = process.cwd()): LoadedConfig {
  const path = findConfigFile(startDir);
  if (!path) {
    throw new Error(
      `No ${CONFIG_FILENAME} found in ${startDir} or any parent directory`,
    );
  }

  const raw = readFileSync(path, "utf8");
  const parsed = parseYaml(raw);
  const config = validateConfig(parsed, path);

  return { config, root: dirname(path), path };
}

function validateConfig(value: unknown, path: string): TwigConfig {
  if (typeof value !== "object" || value === null) {
    throw new Error(`${path}: expected a YAML mapping at the top level`);
  }
  const obj = value as Record<string, unknown>;

  if (obj.layout !== undefined) {
    if (typeof obj.layout !== "object" || obj.layout === null) {
      throw new Error(`${path}: "layout" must be a mapping`);
    }
    const maxCols = (obj.layout as Record<string, unknown>).max_cols;
    if (maxCols !== undefined && typeof maxCols !== "number") {
      throw new Error(`${path}: "layout.max_cols" must be a number`);
    }
  }

  if (obj.worktree_dir !== undefined && typeof obj.worktree_dir !== "string") {
    throw new Error(`${path}: "worktree_dir" must be a string`);
  }

  for (const key of ["global", "stop", "start"] as const) {
    if (obj[key] !== undefined) {
      validateCommandList(obj[key], path, key);
    }
  }

  if (!Array.isArray(obj.panes) || obj.panes.length === 0) {
    throw new Error(`${path}: "panes" must be a non-empty array`);
  }
  for (const [i, pane] of obj.panes.entries()) {
    validatePane(pane, path, i);
  }

  if (obj.ready !== undefined) {
    if (!Array.isArray(obj.ready)) {
      throw new Error(`${path}: "ready" must be an array`);
    }
    for (const [i, entry] of obj.ready.entries()) {
      validateReadyEntry(entry, path, i);
    }
  }

  return obj as unknown as TwigConfig;
}

function validateCommandList(value: unknown, path: string, key: string): void {
  if (!Array.isArray(value)) {
    throw new Error(`${path}: "${key}" must be an array`);
  }
  for (const [i, entry] of value.entries()) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`${path}: "${key}[${i}]" must be a mapping`);
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.cmd !== "string") {
      throw new Error(`${path}: "${key}[${i}].cmd" must be a string`);
    }
    if (e.cwd !== undefined && typeof e.cwd !== "string") {
      throw new Error(`${path}: "${key}[${i}].cwd" must be a string`);
    }
  }
}

function validatePane(value: unknown, path: string, i: number): void {
  if (typeof value !== "object" || value === null) {
    throw new Error(`${path}: "panes[${i}]" must be a mapping`);
  }
  const e = value as Record<string, unknown>;
  if (typeof e.name !== "string" || e.name.length === 0) {
    throw new Error(`${path}: "panes[${i}].name" must be a non-empty string`);
  }
  if (typeof e.cmd !== "string") {
    throw new Error(`${path}: "panes[${i}].cmd" must be a string`);
  }
  if (e.cwd !== undefined && typeof e.cwd !== "string") {
    throw new Error(`${path}: "panes[${i}].cwd" must be a string`);
  }
}

function validateReadyEntry(value: unknown, path: string, i: number): void {
  if (typeof value !== "object" || value === null) {
    throw new Error(`${path}: "ready[${i}]" must be a mapping`);
  }
  const e = value as Record<string, unknown>;
  if (typeof e.name !== "string" || e.name.length === 0) {
    throw new Error(`${path}: "ready[${i}].name" must be a non-empty string`);
  }
  if (typeof e.wait !== "string") {
    throw new Error(`${path}: "ready[${i}].wait" must be a string`);
  }
  if (e.cwd !== undefined && typeof e.cwd !== "string") {
    throw new Error(`${path}: "ready[${i}].cwd" must be a string`);
  }
}

/** Resolves an entry's `cwd` (relative to the worktree root) to an absolute path. */
export function resolveCwd(worktreeRoot: string, cwd: string | undefined): string {
  return cwd ? resolve(worktreeRoot, cwd) : worktreeRoot;
}

const CONFIG_TEMPLATE = `# twig project config — see https://github.com/<you>/twig for the full schema.
# Commit this file; it's shared by every worktree of this project.

layout:
  max_cols: 3

# worktree_dir: ../<project>-worktrees   # optional, default parent dir for \`twig add\`

# global:                      # one-time setup, run once per worktree before the window opens
#   - cwd: ./api
#     cmd: pnpm install

# stop:                        # commands to cleanly stop the currently active worktree's processes
#   - cwd: ./api
#     cmd: docker compose stop api

# start:                       # commands to bring up the newly selected worktree's processes
#   - cwd: ./api
#     cmd: docker compose up -d api

panes:
  - name: dev
    cmd: echo 'replace me with your dev command'

# ready:                       # optional readiness gates; other panes' cmd can chain on these
#   - name: auth
#     cwd: ./api
#     wait: scripts/wait-for-port.sh localhost 3001
`;

/** Writes a template `.twig-config.yml` at `root`; throws if one already exists there. */
export function initConfig(root: string): string {
  const path = join(root, CONFIG_FILENAME);
  if (existsSync(path)) {
    throw new Error(`${path} already exists`);
  }
  writeFileSync(path, CONFIG_TEMPLATE, "utf8");
  return path;
}
