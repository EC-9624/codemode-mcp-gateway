import { constants, promises, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export type StateDirectoryResult = { ok: true; path: string } | { ok: false; message: string };

export type PrivateDirectoryResult =
  | { ok: true; exists: boolean }
  | { ok: false; kind: "unsafe" }
  | { ok: false; kind: "io"; cause: unknown };

export type PrivateFileResult =
  | { ok: true; file: FileHandle; info: Stats }
  | { ok: true; file: undefined }
  | { ok: false; kind: "open" | "stat"; cause: unknown }
  | { ok: false; kind: "unsafe" };

export function hasErrorCode(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

/** Resolve an explicit or XDG-backed private state directory; relative paths are rejected. */
export function resolveStateDirectory(
  label: string,
  subdirectory?: string,
  explicit?: string,
  environment: NodeJS.ProcessEnv = process.env,
): StateDirectoryResult {
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) return { ok: false, message: `${label} must be an absolute path.` };

    return { ok: true, path: resolve(explicit) };
  }

  const xdg = environment.XDG_STATE_HOME;
  if (xdg !== undefined && xdg !== "" && !isAbsolute(xdg))
    return { ok: false, message: "XDG_STATE_HOME must be an absolute path." };

  const base = join(xdg || join(homedir(), ".local", "state"), "codemode-mcp-gateway");

  return { ok: true, path: subdirectory === undefined ? base : join(base, subdirectory) };
}

/** Validate owner and mode on POSIX; Windows relies on inherited user ACLs. */
export function isOwnedWithMode(info: Stats, mode: number): boolean {
  if (process.platform === "win32") return true;

  return (
    (info.mode & 0o777) === mode && (process.getuid === undefined || info.uid === process.getuid())
  );
}

/** Inspect or create a non-symlinked owner-only (0700) directory without silently repairing modes. */
export async function inspectPrivateDirectory(
  path: string,
  create: boolean,
): Promise<PrivateDirectoryResult> {
  // Normalize trailing slashes so lstat checks the directory entry itself, not a symlink target.
  const target = resolve(path);

  try {
    if (create) await promises.mkdir(target, { recursive: true, mode: 0o700 });

    const info = await promises.lstat(target);
    if (!info.isDirectory() || !isOwnedWithMode(info, 0o700)) return { ok: false, kind: "unsafe" };

    return { ok: true, exists: true };
  } catch (cause) {
    if (!create && hasErrorCode(cause, "ENOENT")) return { ok: true, exists: false };

    return { ok: false, kind: "io", cause };
  }
}

/** Open a private regular file (0600) without following symlinks; ownership transfers only on success. */
export async function openPrivateFile(path: string): Promise<PrivateFileResult> {
  let file: FileHandle;
  try {
    // Reject symlinks at open and avoid waiting on a FIFO before the regular-file check.
    file = await promises.open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return { ok: true, file: undefined };

    return { ok: false, kind: "open", cause };
  }

  await using owned = new AsyncDisposableStack();
  owned.use(file);

  let info: Stats;
  try {
    info = await file.stat();
  } catch (cause) {
    return { ok: false, kind: "stat", cause };
  }

  if (!info.isFile() || !isOwnedWithMode(info, 0o600)) return { ok: false, kind: "unsafe" };

  owned.move();

  return { ok: true, file, info };
}
