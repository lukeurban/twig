# Worktree-Aware Tmux Dev Launcher: Implementation Plan

## Goal
A standalone CLI tool, installed once on the machine, that manages a single active tmux window of dev-process panes per project, tied to whichever git worktree is currently selected, and switches cleanly between worktrees without leaving tmux.

## Naming
- Name: `twig` (the tool's own repo/package name)
- Binary / command: `twig`
- Config filename: `.twig-config.yml`

## Scope
- `twig` is its own standalone project/repo, separate from any project it's used on. It contains no project-specific logic.
- Each consuming project supplies its own `.twig-config.yml` at its repo root, committed to that project's repo. The tool finds it by walking up from the current directory — that's the only "detection" involved; everything else in the file is explicit.
- Runtime state (which window/worktree is currently active) is never committed; it lives outside any single worktree's files.

## Config schema (`.twig-config.yml`, per project)

```yaml
layout:
  max_cols: 3

worktree_dir: ../<project>-worktrees   # optional, default parent dir for `twig add`

global:                      # one-time setup, run once per worktree before the window opens
  - cwd: ./api                # relative to the worktree root; omit to default to the root itself
    cmd: pnpm install
  - cwd: ./front
    cmd: pnpm install

stop:                        # commands to cleanly stop the currently active worktree's processes
  - cwd: ./api
    cmd: docker compose stop api

start:                       # commands to bring up the newly selected worktree's processes
  - cwd: ./api
    cmd: docker compose up -d api

panes:
  - name: auth
    cwd: ./api
    # readiness waits, if a pane depends on another, are the project's own concern:
    # a plain script committed to the project, chained directly into cmd.
    cmd: docker compose exec api zsh -lc "scripts/wait-for-file.sh libs/elc/dist/index.js && pnpm auth"
  - name: front
    cwd: ./front
    cmd: pnpm dev
```

Every field is optional except `panes` (at least one pane is required) and each pane's `name`/`cmd`. `cwd` on any entry (`global`, `stop`, `start`, `panes`) is relative to the worktree root and defaults to the root itself when omitted — this is what lets a monorepo like one with `./api` and `./front` run each process from the right subdirectory.

Readiness gating (e.g. "don't start this pane until another service's port is open, or until a build output file exists") is deliberately **not** a twig feature. Twig has no way to know what execution context a pane's `cmd` actually runs in — it might be wrapped in `docker compose exec ... zsh -c "..."`, ssh, or nothing at all — so a check baked into twig itself could never reliably run in the right place. Projects that need this write and commit their own small wait scripts (e.g. a port-poll or a freshness-checked file-poll) and chain them directly into whichever pane's `cmd` needs to wait, exactly as shown above.

## Module layout

```
bin/twig.ts
src/
  config.ts   # locate .twig-config.yml by walking up from cwd to the repo root; load + validate it
  git.ts      # wrap `git worktree list/add/remove`; resolve --git-common-dir
  state.ts    # read/write { project, worktree, windowId } under the shared .git dir
  tmux.ts     # build the max_cols grid, append the implicit control pane, manage window lifecycle
  switch.ts   # orchestrate stop -> global -> start -> new window -> focus -> state -> kill old window
  ui.ts       # interactive picker: raw-mode stdin, arrow nav, active marker, a/s/d bottom bar
```

## tmux grid builder

Named tmux layouts like `tiled` auto-grid by pane count but can't express a column cap, so the grid has to be built explicitly:

- `rows = ceil(total_panes / max_cols)`
- For each new row beyond the first: split down from the current row.
- Within a row: split right for each additional pane, up to `max_cols`.
- Balance pane sizes after the grid is built.
- Each pane is launched with its `cwd` applied (e.g. via `tmux split-window -c <cwd>` / `send-keys 'cd <cwd> && <cmd>'`).
- The implicit control pane (running the tool itself) is appended last, after all configured panes, and is never user-configured.

This should be prototyped standalone against a scratch tmux session before wiring it into the rest of the tool — it's the fiddliest piece.

## State

- Stored under `git rev-parse --git-common-dir` for the project — a location every worktree of that project can see, since worktrees share one `.git` common dir even though each has its own working-tree files.
- Holds the active project identifier, the active worktree path, and the active tmux window id.
- Never committed; it's host/session runtime state, not project configuration.

## Switch flow

1. Read state to find the currently active window, if any.
2. Run `stop` commands (each in its own `cwd`) for the currently active worktree.
3. Run `global` commands (each in its own `cwd`) for the target worktree, if they haven't already been run for it.
4. Run `start` commands (each in its own `cwd`) for the target worktree.
5. Build the new tmux window: configured panes (each in its own `cwd`), then the implicit control pane.
6. Focus the new window; write the new state.
7. Kill the old window — always the last step, since the switch command may itself be running inside the window being destroyed. Doing this last means every other step has already completed by the time the pane that triggered it disappears.

## Interactive UI

- Running the tool with no arguments: lists worktrees (from `git worktree list`), marks the active one.
- Arrow keys move the highlight; a bottom bar shows `[a] add  [s] switch  [d] delete`.
- `a`: prompts for a branch name, creates the worktree under the configured `worktree_dir` default.
- `d`: asks for confirmation, then runs `git worktree remove`; refuses or warns if the target is the currently active worktree.
- `s` / Enter: runs the switch flow above.
- First-ever run, when no window exists yet, bootstraps a new tmux session and window instead of attempting a switch.

## Build order

1. `config.ts` + `git.ts` — config parsing (including per-entry `cwd`) and worktree listing, no tmux involved yet.
2. `tmux.ts` grid builder — tested in isolation against a scratch tmux session, including per-pane `cwd`.
3. `state.ts` — shared-git-dir state read/write.
4. `switch.ts` — full stop/start/window orchestration, with the self-kill-last ordering.
5. `ui.ts` — the interactive picker, wiring `a`/`s`/`d` to `git.ts` and `switch.ts`.

## Open risks

- The manual grid math for `max_cols` is the riskiest part of `tmux.ts` to get right; prototype it before integrating with the rest of the switch flow.
