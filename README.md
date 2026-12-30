# twig

A worktree-aware tmux dev launcher. `twig` manages a single tmux window of
dev-process panes per project, tied to whichever git worktree is currently
selected, and switches cleanly between worktrees without leaving tmux.

## Prerequisites

- [Node.js](https://nodejs.org/) `^18.19.0` or `>=20.5.0`
- [pnpm](https://pnpm.io/) (used to build and globally install twig)
- [tmux](https://github.com/tmux/tmux)
- [git](https://git-scm.com/) with worktree support (2.5+; any reasonably
  recent git has this)

twig shells out to `git` and `tmux` directly, so both need to be on your
`PATH`. It targets macOS/Linux with a POSIX-ish shell (bash/zsh) in each
pane; it hasn't been tried on Windows.

## Install

twig is installed once per machine and used across any number of projects.

```sh
git clone <this-repo> twig
cd twig
pnpm install
pnpm build
pnpm add -g .
```

`pnpm add -g .` registers the `twig` command in pnpm's global bin directory.
If you hit `ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH`, run `pnpm setup` once and
restart your terminal, then retry the command above.

To pick up changes after editing twig itself, rebuild and reinstall:

```sh
pnpm build
pnpm add -g .
```

## Set up a project

Inside the git repo you want to manage with twig:

```sh
twig init
```

This creates a `.twig-config.yml` template at the repo root. Edit it, then
commit it — it's shared config, read by every worktree of that project.

### Config reference (`.twig-config.yml`)

```yaml
layout:
  max_cols: 3                  # tmux panes per row

worktree_dir: ../<project>-worktrees   # optional, default parent dir for `twig add`

global:                        # one-time setup, run once per worktree before the window opens
  - cwd: ./api                 # relative to the worktree root; omit for the root itself
    cmd: pnpm install
  - cwd: ./front
    cmd: pnpm install

stop:                          # commands to cleanly stop the currently active worktree's processes
  - cwd: ./api
    cmd: docker compose stop api

start:                         # commands to bring up the newly selected worktree's processes
  - cwd: ./api
    cmd: docker compose up -d api

panes:                         # at least one pane required; each needs a name and cmd
  - name: auth
    cwd: ./api
    cmd: docker compose exec api zsh -lc "pnpm auth"
  - name: front
    cwd: ./front
    cmd: pnpm dev

ready:                         # optional, purely documentation for now — see note below
  - name: auth
    cwd: ./api
    wait: scripts/wait-for-port.sh localhost 3001
```

Notes:

- Every field is optional except `panes` (at least one entry) and each pane's
  `name`/`cmd`.
- `cwd` on any entry defaults to the worktree root when omitted.
- `global` commands run once per worktree (tracked per-worktree, not
  re-run on later switches back to the same worktree).
- `ready` is currently just a convention for documenting how a pane becomes
  ready; twig doesn't act on it automatically. If another pane's `cmd` needs
  to wait on it, write the wait command directly into that pane's `cmd`.

## Day-to-day use

Run `twig` with no arguments from anywhere inside the project (or one of its
worktrees):

```sh
twig
```

This opens an interactive picker listing the project's worktrees (via
`git worktree list`), with the currently active one marked `●`:

```
twig — myproject

>  ●  main        /Users/me/code/myproject
      feature-x   /Users/me/code/myproject-worktrees/feature-x

[a] add  [s]/Enter switch  [d] delete  [↑/↓] move  [q] quit
```

- `↑`/`↓` — move the cursor
- `s` or `Enter` — switch to the highlighted worktree: runs `stop` for the
  currently active worktree, `global` (if not already run) and `start` for
  the target, builds a fresh tmux window with one pane per configured
  `panes` entry plus a trailing control pane (which re-launches `twig`
  itself, ready for the next switch), focuses it, and kills the old window
  last.
- `a` — prompts for a branch name and creates a new worktree under
  `worktree_dir` (or `../<project>-worktrees` by default)
- `d` — asks for confirmation, then removes the highlighted worktree; refuses
  if it's the currently active one
- `q` / `Ctrl-C` — quit without doing anything

If you run `twig` from inside an existing tmux session, switching moves your
attached client straight to the new window. If you run it outside tmux
entirely, twig creates the session and attaches to it for you.

### Direct commands

For scripting or quick use without the picker:

```sh
twig start   # (re)starts the current worktree: same stop -> global -> start -> new window
             # flow as picking it in the UI. Attaches a new tmux session if you're not
             # already inside one. Safe to run again on the same worktree to force a
             # clean restart.

twig stop    # stops whatever's currently active for this project: runs `stop`,
             # kills its window, and clears state. Does nothing (and says so) if
             # nothing is running.
```

## How it stores state

- Active project/worktree/window info lives under the shared git dir
  (`git rev-parse --git-common-dir`), so every worktree can see it. It's
  never committed.
- Per-worktree "has `global` run yet" markers live under that worktree's own
  git dir (`git rev-parse --git-dir`), so linked worktrees don't collide.

## Development

```sh
pnpm typecheck   # tsc --noEmit
pnpm build       # compile to dist/
pnpm dev         # run bin/twig.ts directly via tsx, no build needed
```
