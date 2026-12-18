import {
  authenticationTarget,
  readConfiguration,
  readEditableConfiguration,
  writeConfiguration,
} from "../config.ts";
import {
  oauthConnection,
  type CredentialOptions,
  type CredentialStore,
  type OAuthConnection,
} from "./credentials.ts";
import { fileCredentialStore } from "./file-store.ts";
import { acquireLease } from "./lease.ts";
import { authorize, isInvalidClient, oauthFailure, type AuthorizeOptions } from "./oauth.ts";
import { AuthResult } from "./result.ts";
import { isDeepStrictEqual } from "node:util";

export type LoginOptions = CredentialOptions & {
  server?: string;
  signal?: AbortSignal;
  /** Ignore any previously saved DCR client registration and re-authorize cleanly. */
  force?: boolean;
  /** Receives only an authorization URL, never tokens or the PKCE verifier. */
  authorize?: (url: URL) => Promise<void>;
  /** Deadline for lock acquisition, discovery, browser waiting, and token exchange. */
  timeoutMs?: number;
};

/** Returns expected auth/storage failures; configuration, infrastructure, and cleanup failures may reject. */
export async function login(path: string, options: LoginOptions = {}): Promise<AuthResult<void>> {
  const timeoutMs = options.timeoutMs ?? 300_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) {
    return AuthResult.failure(
      "invalid",
      "OAuth login timeout must be a positive timer-sized integer.",
    );
  }

  const config = await readConfiguration(path);
  const target = authenticationTarget(config, options.server);
  let enableOAuthInConfig = false;
  let effectiveConfig = target.config;

  // Allow explicit `gw auth login <server>` on remote servers that omitted `oauth` in dotfiles
  // (as long as they did not opt out with `oauth: false` or configure a static Authorization header).
  if (
    options.server !== undefined &&
    effectiveConfig.type === "remote" &&
    effectiveConfig.oauth === undefined &&
    !Object.keys(effectiveConfig.headers ?? {}).some(
      (name) => name.toLowerCase() === "authorization",
    )
  ) {
    const url = URL.parse(effectiveConfig.url);

    const eligible =
      url !== null &&
      url.username === "" &&
      url.password === "" &&
      url.hash === "" &&
      (url.protocol === "https:" || ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname));

    if (eligible) {
      effectiveConfig = { ...effectiveConfig, oauth: {} };
      enableOAuthInConfig = true;
    }
  }

  const connection = oauthConnection(target.name, effectiveConfig);
  if (!connection.ok) return connection;

  using deadlineCleanup = new DisposableStack();

  const deadline = new AbortController();

  const timer = setTimeout(
    () => deadline.abort(new DOMException("OAuth login timed out.", "TimeoutError")),
    timeoutMs,
  );

  deadlineCleanup.defer(() => clearTimeout(timer));

  const signal = AbortSignal.any([
    deadline.signal,
    ...(options.signal === undefined ? [] : [options.signal]),
  ]);

  const store = (options.store ?? fileCredentialStore)(connection.value);
  const authorizeOptions: AuthorizeOptions = {};

  if (options.force !== undefined) authorizeOptions.force = options.force;

  if (options.secrets !== undefined) authorizeOptions.secrets = options.secrets;

  const prepared = await prepareLogin(
    connection.value,
    store,
    signal,
    options.lockDirectory,
    authorizeOptions,
  );

  if (!prepared.ok) return signal.aborted ? oauthFailure(signal.reason, signal) : prepared;

  await using attempt = prepared.value;

  if (signal.aborted) return oauthFailure(signal.reason, signal);

  const cancelled = Promise.withResolvers<void>();
  const abort = () => cancelled.resolve();
  signal.addEventListener("abort", abort, { once: true });

  try {
    await Promise.race([(options.authorize ?? openBrowser)(attempt.url), cancelled.promise]);
  } catch (cause) {
    if (signal.aborted) return oauthFailure(cause, signal);

    return AuthResult.failure(
      "unavailable",
      "Could not present the OAuth authorization URL.",
      cause,
    );
  } finally {
    signal.removeEventListener("abort", abort);
  }

  if (signal.aborted) return oauthFailure(signal.reason, signal);

  const completed = await attempt.complete();
  if (!completed.ok && !isInvalidClient(completed.error.cause)) return completed;

  const acquired = await acquireLease(connection.value, options.lockDirectory, { signal });
  if (!acquired.ok) return signal.aborted ? oauthFailure(signal.reason, signal) : acquired;

  await using lease = acquired.value;

  const guarded = lease.guard(store);
  const current = await guarded.load();
  if (!current.ok) return current;

  if (signal.aborted) return oauthFailure(signal.reason, signal);

  // Consent happens without holding the lease. Only commit against the snapshot
  // that started this attempt, so a concurrent login, logout, or refresh wins.
  if (!isDeepStrictEqual(current.value, attempt.previous)) {
    return AuthResult.failure(
      "required",
      "Credentials changed during sign-in. Run gw auth login again to authorize the current connection.",
    );
  }

  if (!completed.ok) {
    const cleared = await guarded.clear();

    return cleared.ok ? completed : cleared;
  }

  const saved = await guarded.save(completed.value);
  if (!saved.ok) return saved;

  if (enableOAuthInConfig) {
    const editable = await readEditableConfiguration(path);
    const server = editable?.mcp.servers[target.name];

    if (editable !== undefined && server?.type === "remote" && server.oauth === undefined) {
      editable.mcp.servers[target.name] = { ...server, oauth: {} };
      await writeConfiguration(path, editable);
    }
  }

  return saved;
}

/**
 * Removes local credentials only; it does not revoke the upstream's authorization grant.
 * Returns expected auth/storage failures; configuration, infrastructure, and cleanup failures may reject.
 */
export async function logout(
  path: string,
  options: CredentialOptions & { server?: string } = {},
): Promise<AuthResult<void>> {
  const config = await readConfiguration(path);
  const target = authenticationTarget(config, options.server);
  const connection = oauthConnection(target.name, target.config);
  if (!connection.ok) return connection;

  const acquired = await acquireLease(connection.value, options.lockDirectory);
  if (!acquired.ok) return acquired;

  await using lease = acquired.value;

  const store = lease.guard((options.store ?? fileCredentialStore)(connection.value));

  return await store.clear();
}

/** Release the credential lock before browser consent so other credential operations can proceed. */
async function prepareLogin(
  connection: OAuthConnection,
  store: CredentialStore,
  signal: AbortSignal,
  directory: string | undefined,
  options: AuthorizeOptions,
) {
  const acquired = await acquireLease(connection, directory, { signal });
  if (!acquired.ok) return acquired;

  await using lease = acquired.value;

  const prepared = await authorize(
    connection,
    lease.guard(store),
    AbortSignal.any([signal, lease.signal]),
    options,
  );

  const held = lease.check();
  if (!held.ok) {
    if (prepared.ok) await prepared.value[Symbol.asyncDispose]();

    return held;
  }

  // The caller takes ownership of the listener only after lock release succeeds.
  try {
    await lease[Symbol.asyncDispose]();
  } catch (cause) {
    if (prepared.ok) await prepared.value[Symbol.asyncDispose]();

    throw cause;
  }

  return prepared;
}

async function openBrowser(url: URL): Promise<void> {
  console.error("Open this URL to authorize CMG:\n" + url.href);
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const child = Bun.spawn([command, url.href], {
      stdout: "ignore",
      stderr: "ignore",
      timeout: 5_000,
    });

    if ((await child.exited) === 0) return;
  } catch {
    // The displayed URL keeps login usable without a desktop/browser launcher.
  }

  console.error("Could not open a browser automatically. Open the URL above manually.");
}
