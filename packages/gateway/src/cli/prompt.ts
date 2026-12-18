import { createInterface } from "node:readline/promises";

/** Minimal zero-dependency TTY prompt helpers. Non-TTY callers must use flags instead. */
export function isInteractive(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

type PromptChoice<T> = { readonly label: string; readonly value: T; readonly detail?: string };

export async function promptLine(
  message: string,
  defaultValue?: string,
  signal?: AbortSignal,
): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const suffix = defaultValue === undefined ? "" : ` [${defaultValue}]`;

  try {
    const answer = await rl.question(
      `${message}${suffix}: `,
      signal === undefined ? {} : { signal },
    );

    const trimmed = answer.trim();

    return trimmed === "" && defaultValue !== undefined ? defaultValue : trimmed;
  } finally {
    rl.close();
  }
}

export async function promptConfirm(
  message: string,
  defaultYes = true,
  signal?: AbortSignal,
): Promise<boolean> {
  const hint = defaultYes ? "[Y/n]" : "[y/N]";
  const answer = (await promptLine(`${message} ${hint}`, undefined, signal)).toLowerCase();

  if (answer === "") return defaultYes;

  return answer === "y" || answer === "yes";
}

export async function promptSelect<T>(
  message: string,
  choices: readonly PromptChoice<T>[],
  signal?: AbortSignal,
): Promise<T | undefined> {
  if (choices.length === 0) return undefined;

  printChoices(message, choices);

  const raw = await promptLine(`Select 1-${choices.length}`, "1", signal);
  const selected = Number(raw);

  if (!Number.isInteger(selected) || selected < 1 || selected > choices.length) return undefined;

  return choices[selected - 1]?.value;
}

export async function promptMultiSelect<T>(
  message: string,
  choices: readonly PromptChoice<T>[],
  signal?: AbortSignal,
): Promise<T[]> {
  if (choices.length === 0) return [];

  printChoices(message, choices);

  const raw = await promptLine(
    `Select numbers separated by commas, "all", or "none"`,
    "all",
    signal,
  );

  const normalized = raw.toLowerCase();

  if (normalized === "none" || normalized === "") return [];

  if (normalized === "all") return choices.map((choice) => choice.value);

  const selected: T[] = [];
  const seen = new Set<number>();

  for (const part of raw.split(",")) {
    const num = Number(part.trim());
    if (!Number.isInteger(num) || num < 1 || num > choices.length || seen.has(num)) continue;

    seen.add(num);
    const choice = choices[num - 1];
    if (choice !== undefined) selected.push(choice.value);
  }

  return selected;
}

/** Read a single-line secret without echoing characters on a TTY, or read one line from stdin when piped. */
export async function promptSecret(message: string, signal?: AbortSignal): Promise<string> {
  if (!process.stdin.isTTY) {
    const text = await new Response(Bun.stdin.stream()).text();

    return text.replace(/\r?\n$/u, "");
  }

  return await new Promise<string>((resolve, reject) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    let value = "";

    process.stderr.write(`${message}: `);
    stdin.setRawMode(true);
    stdin.resume();

    const cleanup = () => {
      stdin.off("data", onData);
      signal?.removeEventListener("abort", cancel);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const cancel = () => {
      cleanup();
      process.stderr.write("\n");
      reject(new DOMException("Secret prompt cancelled.", "AbortError"));
    };

    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");

      for (const ch of text) {
        if (ch === "\u0003") {
          cancel();

          return;
        }

        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(value);

          return;
        }

        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }

        value += ch;
      }
    };

    signal?.addEventListener("abort", cancel, { once: true });
    stdin.on("data", onData);
  });
}

function printChoices<T>(message: string, choices: readonly PromptChoice<T>[]): void {
  console.error(message);

  for (const [index, choice] of choices.entries()) {
    const detail = choice.detail === undefined ? "" : `  ${choice.detail}`;
    console.error(`  ${index + 1}. ${choice.label}${detail}`);
  }
}
