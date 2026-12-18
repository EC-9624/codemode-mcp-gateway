import { promises } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  hasErrorCode,
  inspectPrivateDirectory,
  openPrivateFile,
  resolveStateDirectory,
  verifyPrivateFile,
  writePrivateSnapshot,
} from "../private-fs.ts";

export const SecretName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);

export type SecretFailure = {
  readonly kind: "invalid" | "storage";
  readonly message: string;
  readonly cause?: unknown;
};

export type SecretResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SecretFailure };

export const SecretResult = {
  success<T>(value: T): SecretResult<T> {
    return { ok: true, value };
  },
  failure(kind: SecretFailure["kind"], message: string, cause?: unknown): SecretResult<never> {
    const error: SecretFailure = cause === undefined ? { kind, message } : { kind, message, cause };

    return { ok: false, error };
  },
};

/**
 * Private per-machine secrets referenced via `{secret:NAME}` in config.json.
 * Never store secret values in declarative dotfiles.
 */
export type SecretStore = {
  get(name: string): Promise<SecretResult<string | undefined>>;
  set(name: string, value: string): Promise<SecretResult<void>>;
  delete(name: string): Promise<SecretResult<boolean>>;
  list(): Promise<SecretResult<string[]>>;
};

/**
 * One owner-only (0600) file per secret inside a mode-0700 non-symlinked directory.
 * Isolating files avoids concurrent lost updates and keeps list() free of secret reads.
 */
export function fileSecretStore(options: { directory?: string } = {}): SecretStore {
  const root = resolveStateDirectory("The gateway secret directory", "secrets", options.directory);

  return {
    async get(name) {
      const checked = secretPath(root, name);
      if (!checked.ok) return checked;

      const directory = await privateDirectory(checked.value.directory, false);
      if (!directory.ok) return directory;

      if (!directory.value) return SecretResult.success(undefined);

      const opened = await openSecret(checked.value.path);
      if (!opened.ok) return opened;

      if (opened.value === undefined) return SecretResult.success(undefined);

      try {
        await using file = opened.value;
        const raw = await file.readFile("utf8");
        const value = raw.endsWith("\n") ? raw.slice(0, -1) : raw;

        if (value === "") {
          return SecretResult.failure(
            "invalid",
            `Stored secret ${JSON.stringify(name)} is empty. Run gw auth set ${name}.`,
          );
        }

        return SecretResult.success(value);
      } catch (cause) {
        return SecretResult.failure("storage", "Could not read the stored secret file.", cause);
      }
    },

    async set(name, value) {
      const checked = secretPath(root, name);
      if (!checked.ok) return checked;

      if (value.length === 0 || /[\r\n\0]/u.test(value)) {
        return SecretResult.failure(
          "invalid",
          "Secret values must be non-empty single-line strings without null bytes.",
        );
      }

      const directory = await privateDirectory(checked.value.directory, true);
      if (!directory.ok) return directory;

      const existing = await verifySecret(checked.value.path);
      if (!existing.ok) return existing;

      try {
        await writePrivateSnapshot(checked.value.path, value + "\n");
      } catch (cause) {
        return SecretResult.failure("storage", "Could not save the secret file.", cause);
      }

      return SecretResult.success(undefined);
    },

    async delete(name) {
      const checked = secretPath(root, name);
      if (!checked.ok) return checked;

      const directory = await privateDirectory(checked.value.directory, false);
      if (!directory.ok) return directory;

      if (!directory.value) return SecretResult.success(false);

      const existing = await verifySecret(checked.value.path);
      if (!existing.ok) return existing;

      if (!existing.value) return SecretResult.success(false);

      try {
        await promises.unlink(checked.value.path);
      } catch (cause) {
        if (hasErrorCode(cause, "ENOENT")) return SecretResult.success(false);

        return SecretResult.failure("storage", "Could not remove the secret file.", cause);
      }

      return SecretResult.success(true);
    },

    async list() {
      if (!root.ok) return SecretResult.failure("invalid", root.message);

      const directory = await privateDirectory(root.path, false);
      if (!directory.ok) return directory;

      if (!directory.value) return SecretResult.success([]);

      try {
        const entries = await promises.readdir(root.path, { withFileTypes: true });
        const names: string[] = [];

        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith(".secret")) continue;

          const name = entry.name.slice(0, -".secret".length);
          if (SecretName.safeParse(name).success) names.push(name);
        }

        return SecretResult.success(names.sort());
      } catch (cause) {
        return SecretResult.failure("storage", "Could not list the secret directory.", cause);
      }
    },
  };
}

/** Load only the named secrets required by a server or operation. */
export async function loadNamedSecrets(
  store: SecretStore,
  names: readonly string[],
): Promise<SecretResult<Record<string, string | undefined>>> {
  const values: Record<string, string | undefined> = {};
  Object.setPrototypeOf(values, null);

  for (const name of new Set(names)) {
    const loaded = await store.get(name);
    if (!loaded.ok) return loaded;

    values[name] = loaded.value;
  }

  return SecretResult.success(values);
}

function secretPath(
  root: ReturnType<typeof resolveStateDirectory>,
  name: string,
): SecretResult<{ directory: string; path: string }> {
  if (!root.ok) return SecretResult.failure("invalid", root.message);

  if (!SecretName.safeParse(name).success) {
    return SecretResult.failure(
      "invalid",
      `Invalid secret name ${JSON.stringify(name)}. Use letters, digits, underscores, or hyphens starting with a letter or underscore.`,
    );
  }

  return SecretResult.success({ directory: root.path, path: join(root.path, `${name}.secret`) });
}

async function privateDirectory(path: string, create: boolean): Promise<SecretResult<boolean>> {
  const result = await inspectPrivateDirectory(path, create);
  if (result.ok) return SecretResult.success(result.exists);

  if (result.kind === "unsafe") {
    return SecretResult.failure(
      "storage",
      "The gateway secret directory must be owned by this user, not symlinked, and have mode 0700.",
    );
  }

  return SecretResult.failure(
    "storage",
    "Could not access the private gateway secret directory.",
    result.cause,
  );
}

async function openSecret(path: string) {
  const opened = await openPrivateFile(path);
  if (opened.ok) return SecretResult.success(opened.file);

  return secretFailure(opened);
}

async function verifySecret(path: string): Promise<SecretResult<boolean>> {
  const verified = await verifyPrivateFile(path);
  if (verified.ok) return SecretResult.success(verified.exists);

  return secretFailure(verified);
}

function secretFailure(
  failure:
    | { readonly kind: "unsafe" }
    | { readonly kind: "open" | "stat" | "close"; readonly cause: unknown },
): SecretResult<never> {
  if (failure.kind === "unsafe") {
    return SecretResult.failure(
      "storage",
      "The secret file must be a regular file owned by this user with mode 0600.",
    );
  }

  if (failure.kind === "open") {
    return SecretResult.failure(
      "storage",
      "Could not open the non-symlinked secret file.",
      failure.cause,
    );
  }

  return SecretResult.failure("storage", "Could not inspect the secret file.", failure.cause);
}
