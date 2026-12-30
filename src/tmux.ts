import { execa } from "execa";

export interface PaneSpec {
  name: string;
  cwd: string;
  cmd: string;
}

export interface BuildWindowOptions {
  session: string;
  windowName: string;
  panes: PaneSpec[];
  maxCols: number;
  /** cwd for the implicit control pane appended last. */
  controlPaneCwd: string;
  /** Command that re-launches the tool itself in the control pane. */
  controlPaneCmd: string;
}

export interface BuiltWindow {
  windowId: string;
  /** Pane ids in the same order as `panes`, with the control pane's id last. */
  paneIds: string[];
}

export async function isTmuxRunning(): Promise<boolean> {
  return Boolean(process.env.TMUX);
}

export async function sessionExists(session: string): Promise<boolean> {
  const result = await execa("tmux", ["has-session", "-t", session], { reject: false });
  return result.exitCode === 0;
}

/** Row sizes for a left-to-right, top-to-bottom grid capped at `maxCols` columns. */
export function computeRowSizes(total: number, maxCols: number): number[] {
  if (total <= 0) return [];
  if (maxCols <= 0) throw new Error("maxCols must be a positive number");
  const sizes: number[] = [];
  let remaining = total;
  while (remaining > 0) {
    const size = Math.min(maxCols, remaining);
    sizes.push(size);
    remaining -= size;
  }
  return sizes;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function newSession(session: string, windowName: string, cwd: string): Promise<{ windowId: string; paneId: string }> {
  const { stdout } = await execa("tmux", [
    "new-session",
    "-d",
    "-s", session,
    "-n", windowName,
    "-c", cwd,
    "-P", "-F", "#{window_id}:#{pane_id}",
  ]);
  const [windowId, paneId] = stdout.trim().split(":");
  return { windowId, paneId };
}

async function newWindow(session: string, windowName: string, cwd: string): Promise<{ windowId: string; paneId: string }> {
  // "-t" here is a target-window, resolved against window names across the whole
  // server before session names; "session:" (trailing colon, no index) pins it to
  // this session unambiguously even if some other session has a same-named window.
  const { stdout } = await execa("tmux", [
    "new-window",
    "-t", `${session}:`,
    "-n", windowName,
    "-c", cwd,
    "-P", "-F", "#{window_id}:#{pane_id}",
  ]);
  const [windowId, paneId] = stdout.trim().split(":");
  return { windowId, paneId };
}

async function splitRight(paneId: string, cwd: string): Promise<string> {
  const { stdout } = await execa("tmux", [
    "split-window", "-h",
    "-t", paneId,
    "-c", cwd,
    "-P", "-F", "#{pane_id}",
  ]);
  return stdout.trim();
}

async function splitDown(paneId: string, cwd: string): Promise<string> {
  const { stdout } = await execa("tmux", [
    "split-window", "-v",
    "-t", paneId,
    "-c", cwd,
    "-P", "-F", "#{pane_id}",
  ]);
  return stdout.trim();
}

async function sendKeys(paneId: string, keys: string): Promise<void> {
  await execa("tmux", ["send-keys", "-t", paneId, keys, "Enter"]);
}

/**
 * Evenly resizes every row and every column within each row. `select-layout
 * -E` only rebalances the split containers that are ancestors of the
 * currently active pane, so sibling rows/columns outside that chain are left
 * at whatever uneven size they were split to; explicit `resize-pane` calls
 * are used instead so every cell is sized deterministically.
 */
async function balanceGrid(windowId: string, rows: string[][]): Promise<void> {
  const { stdout } = await execa("tmux", [
    "display-message", "-p", "-t", windowId, "#{window_width} #{window_height}",
  ]);
  const [windowWidth, windowHeight] = stdout.trim().split(" ").map(Number);

  const rowHeights = distributeEvenly(windowHeight, rows.length);
  for (let row = 0; row < rows.length - 1; row++) {
    await execa("tmux", ["resize-pane", "-t", rows[row][0], "-y", String(rowHeights[row])]);
  }

  for (const row of rows) {
    const colWidths = distributeEvenly(windowWidth, row.length);
    for (let col = 0; col < row.length - 1; col++) {
      await execa("tmux", ["resize-pane", "-t", row[col], "-x", String(colWidths[col])]);
    }
  }
}

/** Splits `total` minus the borders between `n` cells into `n` near-equal sizes. */
function distributeEvenly(total: number, n: number): number[] {
  const available = total - (n - 1);
  const base = Math.floor(available / n);
  const remainder = available - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < remainder ? 1 : 0));
}

/**
 * Builds the pane grid for a new window: the configured panes in row-major
 * order up to `maxCols` columns per row, followed by the implicit control
 * pane. The first pane of a freshly created window/session is reused as the
 * grid's first cell rather than split anew.
 *
 * Rows are created first (splitting each new row down from the previous
 * row's pane while that pane still spans the full window width), and only
 * then is each row split into its columns. Splitting a row into columns
 * before creating the next row would leave only that row's last column
 * spanning full height, since `split-window` only ever divides the single
 * pane it targets.
 */
async function buildGrid(firstPaneId: string, cwds: string[], maxCols: number): Promise<string[][]> {
  const rowSizes = computeRowSizes(cwds.length, maxCols);

  const rowStartIndex: number[] = [];
  for (let r = 0, acc = 0; r < rowSizes.length; r++) {
    rowStartIndex.push(acc);
    acc += rowSizes[r];
  }

  const rowFirstPanes: string[] = [firstPaneId];
  for (let row = 1; row < rowSizes.length; row++) {
    const cwd = cwds[rowStartIndex[row]];
    rowFirstPanes.push(await splitDown(rowFirstPanes[row - 1], cwd));
  }

  const rows: string[][] = [];
  for (let row = 0; row < rowSizes.length; row++) {
    let pane = rowFirstPanes[row];
    const cols = [pane];
    for (let col = 1; col < rowSizes[row]; col++) {
      pane = await splitRight(pane, cwds[rowStartIndex[row] + col]);
      cols.push(pane);
    }
    rows.push(cols);
  }

  return rows;
}

export async function buildWindow(options: BuildWindowOptions): Promise<BuiltWindow> {
  const { session, windowName, panes, maxCols, controlPaneCwd, controlPaneCmd } = options;
  const firstPaneCwd = panes[0]?.cwd ?? controlPaneCwd;

  const { windowId, paneId: firstPaneId } = (await sessionExists(session))
    ? await newWindow(session, windowName, firstPaneCwd)
    : await newSession(session, windowName, firstPaneCwd);

  const cwds = [...panes.map((p) => p.cwd), controlPaneCwd];
  const rows = await buildGrid(firstPaneId, cwds, maxCols);
  const paneIds = rows.flat();

  for (const [i, pane] of panes.entries()) {
    await sendKeys(paneIds[i], `cd ${shellQuote(pane.cwd)} && ${pane.cmd}`);
  }
  const controlPaneId = paneIds[paneIds.length - 1];
  await sendKeys(controlPaneId, `cd ${shellQuote(controlPaneCwd)} && ${controlPaneCmd}`);

  await balanceGrid(windowId, rows);

  return { windowId, paneIds };
}

export async function selectWindow(windowId: string): Promise<void> {
  await execa("tmux", ["select-window", "-t", windowId]);
}

/**
 * Moves the client attached to *this* terminal to `windowId`, even if that
 * window belongs to a different session. `select-window` only changes which
 * window is active within its own session — it does nothing for a client
 * currently attached elsewhere, which is the common case when `twig` itself
 * runs inside a tmux pane.
 */
export async function switchClient(windowId: string): Promise<void> {
  await execa("tmux", ["switch-client", "-t", windowId]);
}

export async function killWindow(windowId: string): Promise<void> {
  await execa("tmux", ["kill-window", "-t", windowId], { reject: false });
}

export async function attachSession(session: string): Promise<void> {
  await execa("tmux", ["attach-session", "-t", session], { stdio: "inherit" });
}
