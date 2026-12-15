export type SubprocessOptions = {
  cwd?: string;
  environment?: NodeJS.ProcessEnv;
  stdin?: "pipe" | "ignore";
  timeoutMs?: number;
};

export type SubprocessResult = {
  code: number;
  stdout: string;
  stderr: string;
};

/** Run a child process to completion with a watchdog so hung exits fail instead of stalling. */
export async function runSubprocess(
  command: readonly string[],
  options: SubprocessOptions = {},
): Promise<SubprocessResult> {
  const timeoutMs = options.timeoutMs ?? 5_000;

  const child = Bun.spawn([...command], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.environment === undefined
      ? {}
      : { env: { ...process.env, ...options.environment } }),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;

  const watchdog = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);

  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (timedOut) {
      throw new Error(
        `Subprocess timed out after ${timeoutMs}ms: ${command.join(" ")}\nstderr: ${stderr}`,
      );
    }

    return { code, stdout, stderr };
  } finally {
    clearTimeout(watchdog);
    if (child.exitCode === null) child.kill("SIGKILL");

    await child.exited;
  }
}
