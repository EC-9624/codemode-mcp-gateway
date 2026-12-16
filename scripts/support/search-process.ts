import { fileURLToPath } from "node:url";

type SearchProcessResult =
  | { status: "completed" }
  | { status: "failed"; exitCode: number; signal: string | number | null }
  | { status: "timed-out" };

/** A parent watchdog can terminate synchronous indexing/search that blocks a child's own timers. */
export async function runSearchProcess(
  script: URL,
  args: readonly string[],
): Promise<SearchProcessResult> {
  const child = Bun.spawn(
    [process.execPath, "--conditions=development", fileURLToPath(script), ...args],
    {
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    },
  );

  let timedOut = false;

  const watchdog = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, 120_000);

  try {
    const code = await child.exited;

    if (timedOut) return { status: "timed-out" };

    if (code !== 0 || child.signalCode !== null) {
      return { status: "failed", exitCode: code, signal: child.signalCode };
    }

    return { status: "completed" };
  } finally {
    clearTimeout(watchdog);

    if (child.exitCode === null) child.kill("SIGKILL");
  }
}
