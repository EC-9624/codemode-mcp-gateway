import { constants, promises, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { GatewayError } from "./errors.ts";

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

export type PrivateFileVerification =
  | { ok: true; exists: boolean }
  | { ok: false; kind: "open" | "stat" | "close"; cause: unknown }
  | { ok: false; kind: "unsafe" };

export type AtomicWriteOptions = {
  readonly temporaryPrefix: string;
  readonly symlinkTargetError: (path: string) => string;
  readonly notRegularFileError: (path: string) => string;
  readonly inspectError: (path: string) => string;
  readonly directoryError?: string;
  readonly writeError: (target: string) => string;
};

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

/** Verify an existing private file by opening and closing it without reading its contents. */
export async function verifyPrivateFile(path: string): Promise<PrivateFileVerification> {
  const opened = await openPrivateFile(path);
  if (!opened.ok) return opened;

  if (opened.file === undefined) return { ok: true, exists: false };

  try {
    await opened.file.close();
  } catch (cause) {
    return { ok: false, kind: "close", cause };
  }

  return { ok: true, exists: true };
}

/**
 * Atomically replace a file while preserving existing symlink targets and file modes.
 * Temporary files are created owner-only and removed on every failure path.
 */
export async function writeAtomicPreservingSymlink(
  path: string,
  content: string,
  options: AtomicWriteOptions,
): Promise<string> {
  let target = resolve(path);
  let mode = 0o600;

  try {
    const info = await promises.lstat(target);

    if (info.isSymbolicLink()) {
      target = await promises.realpath(target);
      const realInfo = await promises.stat(target);

      if (!realInfo.isFile()) throw new GatewayError(options.symlinkTargetError(path));

      mode = realInfo.mode & 0o777;
    } else if (info.isFile()) {
      mode = info.mode & 0o777;
    } else {
      throw new GatewayError(options.notRegularFileError(path));
    }
  } catch (cause) {
    if (cause instanceof GatewayError) throw cause;

    if (!hasErrorCode(cause, "ENOENT")) {
      throw new GatewayError(options.inspectError(path), { cause });
    }
  }

  try {
    await promises.mkdir(dirname(target), { recursive: true, mode: 0o700 });
  } catch (cause) {
    if (options.directoryError === undefined) throw cause;

    throw new GatewayError(options.directoryError, { cause });
  }

  const temporary = join(dirname(target), `${options.temporaryPrefix}${crypto.randomUUID()}.tmp`);

  try {
    await atomicReplaceFile(target, content, temporary, mode);
  } catch (cause) {
    throw new GatewayError(options.writeError(target), { cause });
  }

  return target;
}

/** Write a complete private snapshot and replace the destination atomically. */
export async function writePrivateSnapshot(path: string, content: string): Promise<void> {
  const temporary = path + "." + crypto.randomUUID() + ".tmp";

  await atomicReplaceFile(path, content, temporary, 0o600);
}

async function atomicReplaceFile(
  target: string,
  content: string,
  temporary: string,
  mode: number,
): Promise<void> {
  try {
    // Close before replacement for Windows. Readers see only the old or new complete snapshot.
    {
      await using file = await promises.open(temporary, "wx", mode);
      await file.writeFile(content, "utf8");
      await file.sync();
    }

    await promises.rename(temporary, target);
  } finally {
    await promises.rm(temporary, { force: true });
  }
}
