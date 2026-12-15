import { randomBytes } from "node:crypto";
import { link, open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { GatewayError } from "../errors.ts";
import {
  hasErrorCode,
  inspectPrivateDirectory,
  openPrivateFile,
  resolveStateDirectory,
} from "../private-fs.ts";

export const httpCredential = z
  .string()
  .min(32)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/);

/** Explicit environment settings take precedence, including invalid/empty values. Never provision on read. */
export async function httpToken(): Promise<string> {
  if (process.env.GW_HTTP_TOKEN !== undefined) return environmentToken();

  const saved = await readToken(tokenPath());
  if (saved !== undefined) return saved;

  throw new GatewayError(
    "No HTTP token is configured. Run gw setup --transport http or set GW_HTTP_TOKEN.",
  );
}

/** Only explicit setup may create a credential. Existing tokens are validated, never replaced. */
export async function prepareHttpToken(): Promise<
  { source: "environment" } | { source: "file"; path: string; created: boolean }
> {
  if (process.env.GW_HTTP_TOKEN !== undefined) {
    environmentToken();

    return { source: "environment" };
  }

  const path = tokenPath();
  if ((await readToken(path)) !== undefined) return { source: "file", path, created: false };

  await privateDirectory(dirname(path), true);
  const pending = join(dirname(path), `.token-${crypto.randomUUID()}`);
  let created = true;

  try {
    let file;
    try {
      file = await open(pending, "wx", 0o600);
    } catch (cause) {
      throw new GatewayError("Could not create the private HTTP token file.", { cause });
    }

    try {
      await using owned = file;
      await owned.writeFile(randomBytes(32).toString("hex") + "\n");
      await owned.sync();
    } catch (cause) {
      throw new GatewayError("Could not write the private HTTP token.", { cause });
    }

    try {
      // Publish complete bytes without replacing a concurrent setup's credential.
      await link(pending, path);
    } catch (cause) {
      if (!hasErrorCode(cause, "EEXIST"))
        throw new GatewayError("Could not save the private HTTP token.", { cause });

      created = false;
    }
  } finally {
    await rm(pending, { force: true });
  }

  if ((await readToken(path)) === undefined)
    throw new GatewayError(
      "The HTTP token disappeared during setup. Run gw setup --transport http again.",
    );

  return { source: "file", path, created };
}

function tokenPath(): string {
  const location = resolveStateDirectory("The HTTP token directory");
  if (!location.ok) throw new GatewayError(location.message);

  return join(location.path, "token");
}

function environmentToken(): string {
  const parsed = httpCredential.safeParse(process.env.GW_HTTP_TOKEN);
  if (!parsed.success)
    throw new GatewayError(
      "GW_HTTP_TOKEN must contain 32–256 letters, digits, underscores, or hyphens. Unset it to use the setup-created token file.",
    );

  return parsed.data;
}

async function privateDirectory(path: string, create: boolean): Promise<boolean> {
  const result = await inspectPrivateDirectory(path, create);
  if (result.ok) return result.exists;

  if (result.kind === "unsafe")
    throw new GatewayError(
      "The HTTP token directory must be owned by this user, not symlinked, and have mode 0700.",
    );

  throw new GatewayError(
    create
      ? "Could not create the private HTTP token directory."
      : "Could not inspect the HTTP token directory.",
    { cause: result.cause },
  );
}

async function readToken(path: string): Promise<string | undefined> {
  if (!(await privateDirectory(dirname(path), false))) return undefined;

  const opened = await openPrivateFile(path);
  if (!opened.ok) {
    if (opened.kind === "unsafe")
      throw new GatewayError(
        "The HTTP token file must be a regular file owned by this user with mode 0600.",
      );

    if (opened.kind === "stat")
      throw new GatewayError("Could not inspect the HTTP token file.", { cause: opened.cause });

    throw new GatewayError(
      "Could not open the HTTP token file. It must be a readable, non-symlinked private file.",
      { cause: opened.cause },
    );
  }

  if (opened.file === undefined) return undefined;

  let content: string;
  try {
    await using owned = opened.file;
    // Allow a 256-byte ASCII token plus CRLF; reject oversized files before reading them.
    if (opened.info.size > 258)
      throw new GatewayError(
        "The HTTP token file is invalid. It must contain one private token of 32–256 letters, digits, underscores, or hyphens.",
      );

    content = await owned.readFile("utf8");
  } catch (cause) {
    if (cause instanceof GatewayError) throw cause;

    throw new GatewayError("Could not read the HTTP token file.", { cause });
  }

  const parsed = httpCredential.safeParse(content.trim());
  if (!parsed.success)
    throw new GatewayError(
      "The HTTP token file is invalid. It must contain one private token of 32–256 letters, digits, underscores, or hyphens.",
    );

  return parsed.data;
}
