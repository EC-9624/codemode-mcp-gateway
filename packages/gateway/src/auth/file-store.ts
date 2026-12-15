import { promises } from "node:fs";
import { join } from "node:path";
import {
  credentialName,
  Credentials,
  type CredentialStore,
  type OAuthConnection,
} from "./credentials.ts";
import { AuthResult } from "./result.ts";
import {
  hasErrorCode,
  inspectPrivateDirectory,
  openPrivateFile,
  resolveStateDirectory,
} from "../private-fs.ts";

/**
 * Plaintext snapshots protected by owner-only filesystem permissions (inherited ACLs on Windows).
 * Construction does no I/O; relative directories fail on use. Reads never create files or cache tokens.
 * Atomic replacement prevents partial reads, not competing refreshes: callers still need the credential lease.
 */
export function fileCredentialStore(
  connection: OAuthConnection,
  options: { directory?: string } = {},
): CredentialStore {
  const location = credentialLocation(connection, options.directory);

  return {
    async load() {
      if (!location.ok) return location;

      const directory = await privateDirectory(location.value.directory, false);
      if (!directory.ok) return directory;

      if (!directory.value) return AuthResult.success(undefined);

      const opened = await openCredential(location.value.path);
      if (!opened.ok) return opened;

      if (opened.value === undefined) return AuthResult.success(undefined);

      let content: string;
      try {
        await using file = opened.value;
        content = await file.readFile("utf8");
      } catch (cause) {
        return AuthResult.failure("storage", "Could not read the OAuth credential file.", cause);
      }

      let input: unknown;
      try {
        input = JSON.parse(content);
      } catch (cause) {
        return AuthResult.failure(
          "invalid",
          "Stored OAuth credentials are invalid. Run gw auth logout, then gw auth login.",
          cause,
        );
      }

      const parsed = Credentials.safeParse(input);
      if (!parsed.success || parsed.data.upstreamUrl !== location.value.url)
        return AuthResult.failure(
          "invalid",
          "Stored OAuth credentials do not match this connection. Run gw auth logout, then gw auth login.",
        );

      return AuthResult.success(parsed.data);
    },
    async save(value) {
      if (!location.ok) return location;

      const parsed = Credentials.safeParse(value);
      if (!parsed.success || parsed.data.upstreamUrl !== location.value.url)
        return AuthResult.failure(
          "invalid",
          "Cannot store credentials for a different upstream connection.",
        );

      const directory = await privateDirectory(location.value.directory, true);
      if (!directory.ok) return directory;

      // Replacement must refuse an existing unsafe path just as load() does, even
      // though publishing the new snapshot uses rename rather than an in-place write.
      const existing = await verifyCredential(location.value.path);
      if (!existing.ok) return existing;

      try {
        await writeSnapshot(location.value.path, JSON.stringify(parsed.data) + "\n");
      } catch (cause) {
        return AuthResult.failure(
          "storage",
          "Could not save the OAuth credential file. Authorization may need to be repeated.",
          cause,
        );
      }

      return AuthResult.success(undefined);
    },
    async clear() {
      if (!location.ok) return location;

      const directory = await privateDirectory(location.value.directory, false);
      if (!directory.ok) return directory;

      if (!directory.value) return AuthResult.success(undefined);

      const existing = await verifyCredential(location.value.path);
      if (!existing.ok) return existing;

      if (!existing.value) return AuthResult.success(undefined);

      try {
        await promises.unlink(location.value.path);
      } catch (cause) {
        if (!hasErrorCode(cause, "ENOENT"))
          return AuthResult.failure(
            "storage",
            "Could not remove the OAuth credential file.",
            cause,
          );
      }

      return AuthResult.success(undefined);
    },
  };
}

function credentialLocation(connection: OAuthConnection, directory: string | undefined) {
  const root = resolveStateDirectory("The OAuth credential directory", "credentials", directory);
  if (!root.ok) return AuthResult.failure("invalid", root.message);

  const url = URL.parse(connection.url);
  if (url === null)
    return AuthResult.failure("invalid", "The OAuth upstream URL must be absolute.");

  return AuthResult.success({
    directory: root.path,
    path: join(root.path, credentialName(connection) + ".json"),
    url: url.href,
  });
}

async function privateDirectory(path: string, create: boolean): Promise<AuthResult<boolean>> {
  const result = await inspectPrivateDirectory(path, create);
  if (result.ok) return AuthResult.success(result.exists);

  if (result.kind === "unsafe")
    return AuthResult.failure(
      "storage",
      "The OAuth credential directory must be owned by this user, not symlinked, and have mode 0700.",
    );

  return AuthResult.failure(
    "storage",
    "Could not access the private OAuth credential directory.",
    result.cause,
  );
}

/** Transfers the opened handle only after validating it; missing is distinct from unreadable. */
async function openCredential(path: string) {
  const opened = await openPrivateFile(path);
  if (opened.ok) return AuthResult.success(opened.file);

  if (opened.kind === "unsafe")
    return AuthResult.failure(
      "storage",
      "The OAuth credential file must be a regular file owned by this user with mode 0600.",
    );

  if (opened.kind === "stat")
    return AuthResult.failure(
      "storage",
      "Could not inspect the OAuth credential file.",
      opened.cause,
    );

  return AuthResult.failure(
    "storage",
    "Could not open the non-symlinked OAuth credential file.",
    opened.cause,
  );
}

async function verifyCredential(path: string): Promise<AuthResult<boolean>> {
  const opened = await openCredential(path);
  if (!opened.ok) return opened;

  if (opened.value === undefined) return AuthResult.success(false);

  try {
    await opened.value.close();
  } catch (cause) {
    return AuthResult.failure("storage", "Could not inspect the OAuth credential file.", cause);
  }

  return AuthResult.success(true);
}

async function writeSnapshot(path: string, content: string): Promise<void> {
  const temporary = path + "." + crypto.randomUUID() + ".tmp";
  try {
    // Close before replacement for Windows. Readers see only the old or new complete snapshot.
    {
      await using owned = await promises.open(temporary, "wx", 0o600);
      await owned.writeFile(content, "utf8");
      await owned.sync();
    }

    await promises.rename(temporary, path);
  } finally {
    await promises.rm(temporary, { force: true });
  }
}
