#!/usr/bin/env node
import { initConfig, loadConfig } from "../src/config.js";
import { projectIdentifier, repoRoot } from "../src/git.js";
import { runUI } from "../src/ui.js";
import { stopActive, switchTo } from "../src/switch.js";
import { attachSession, isTmuxRunning } from "../src/tmux.js";

try {
  const command = process.argv[2];

  if (command === "init") {
    const root = await repoRoot(process.cwd());
    const path = initConfig(root);
    console.log(`Created ${path}`);
  } else if (command === "start") {
    const { config, root } = loadConfig(process.cwd());
    const { windowId } = await switchTo({ configRoot: root, config, targetWorktree: root });
    if (!(await isTmuxRunning())) {
      await attachSession(await projectIdentifier(root));
    }
    console.log(`Started ${root} (window ${windowId})`);
  } else if (command === "stop") {
    const { config, root } = loadConfig(process.cwd());
    const stopped = await stopActive(root, config);
    console.log(stopped ? `Stopped ${stopped.worktree}` : "Nothing is currently running.");
  } else {
    await runUI(process.cwd());
  }

  process.exit(0);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
