import type { CredentialOptions } from "../auth/credentials.ts";
import { login, logout, type LoginOptions } from "../auth/login.ts";
import { fileSecretStore } from "../auth/secrets.ts";
import { inspectAuth, type ServerAuthStatus } from "../auth/status.ts";
import { readConfiguration } from "../config.ts";
import { GatewayError } from "../errors.ts";
import { httpReconnect } from "../http/client.ts";
import { httpToken } from "../http/token.ts";
import type { Command } from "./command.ts";
import { printTable, withProgress } from "./presentation.ts";
import { isInteractive, promptSecret, promptSelect } from "./prompt.ts";

type SessionOptions = CredentialOptions & { signal: AbortSignal };
type AuthLoginCommand = Extract<Command, { kind: "auth-login" }>;
type AuthLogoutCommand = Extract<Command, { kind: "auth-logout" }>;

export async function runAuthStatus(
  path: string,
  json: boolean,
  options: CredentialOptions,
): Promise<number> {
  const config = await readConfiguration(path);
  const statuses = await inspectAuth(config, options);

  if (json) {
    console.log(JSON.stringify({ ok: true, servers: statuses }));

    return 0;
  }

  const rows = statuses.map((entry) => [
    entry.server,
    authModeLabel(entry),
    authStateLabel(entry),
    entry.nextAction ?? "",
  ]);

  printTable(["SERVER", "AUTH", "STATUS", "NEXT"], rows);

  return 0;
}

export async function runAuthLogin(
  path: string,
  command: AuthLoginCommand,
  options: SessionOptions,
): Promise<number> {
  const config = await readConfiguration(path);

  const baseLoginOptions: LoginOptions = {
    signal: options.signal,
    force: command.force,
    ...credentialOptions(options),
  };

  if (command.all) {
    const statuses = await inspectAuth(config, options);

    const targets = statuses.filter(
      (entry) =>
        !entry.disabled &&
        entry.oauth !== undefined &&
        (command.force ||
          entry.oauth.status === "needs-login" ||
          entry.oauth.status === "invalid" ||
          (entry.oauth.status === "expired" && !entry.oauth.hasRefreshToken)),
    );

    if (targets.length === 0) {
      console.log("All OAuth servers are already authorized.");

      return 0;
    }

    let failures = 0;

    for (const target of targets) {
      if (options.signal.aborted) break;

      console.error(`Authorizing ${target.server}…`);

      const result = await withProgress(`Waiting for ${target.server} authorization…`, true, () =>
        login(path, { ...baseLoginOptions, server: target.server }),
      );

      if (result.ok) {
        console.log(`Authorized ${target.server}.`);
      } else {
        console.error(`${target.server}: ${result.error.message}`);
        failures++;
      }
    }

    await notifyRunningGateway(config.service.port, options.signal);

    return failures === 0 ? 0 : 1;
  }

  let selectedServer = command.server;

  if (selectedServer === undefined && isInteractive()) {
    const statuses = await inspectAuth(config, options);
    const oauthServers = statuses.filter((entry) => entry.oauth !== undefined);

    if (oauthServers.length > 1) {
      const sorted = [...oauthServers].sort((a, b) => Number(a.ready) - Number(b.ready));
      selectedServer = await promptSelect(
        "Select an OAuth server to authorize:",
        sorted.map((entry) => ({
          label: entry.server,
          detail: authStateLabel(entry),
          value: entry.server,
        })),
        options.signal,
      );

      if (selectedServer === undefined) {
        console.error("No server selected.");

        return 1;
      }
    }
  }

  const loginOptions: LoginOptions = { ...baseLoginOptions };

  if (selectedServer !== undefined) loginOptions.server = selectedServer;

  const result = await withProgress("Waiting for upstream authorization…", true, () =>
    login(path, loginOptions),
  );

  if (!result.ok) {
    console.error(result.error.message);

    return 1;
  }

  console.log("Upstream authorization saved.");
  await notifyRunningGateway(config.service.port, options.signal);

  return 0;
}

export async function runAuthLogout(
  path: string,
  command: AuthLogoutCommand,
  options: CredentialOptions,
): Promise<number> {
  const logoutOptions: CredentialOptions & { server?: string } = credentialOptions(options);

  if (command.server !== undefined) logoutOptions.server = command.server;

  const result = await logout(path, logoutOptions);

  if (!result.ok) {
    console.error(result.error.message);

    return 1;
  }

  console.log("Local upstream credentials removed. This does not revoke the upstream grant.");

  return 0;
}

export async function runAuthSet(
  path: string,
  name: string,
  options: SessionOptions,
): Promise<number> {
  const store = options.secrets ?? fileSecretStore();
  let value: string;

  try {
    value = await promptSecret(`Enter value for secret "${name}"`, options.signal);
  } catch (cause) {
    if (options.signal.aborted || (cause instanceof Error && cause.name === "AbortError")) {
      throw cause;
    }

    throw new GatewayError("Could not read secret input.", { cause });
  }

  const saved = await store.set(name, value);
  if (!saved.ok) {
    console.error(saved.error.message);

    return 1;
  }

  console.log(`Stored private secret "${name}". Reference it in config.json as {secret:${name}}.`);

  try {
    const config = await readConfiguration(path);
    await notifyRunningGateway(config.service.port, options.signal);
  } catch {
    // Config may not exist yet when pre-seeding secrets.
  }

  return 0;
}

export async function runAuthUnset(name: string, options: CredentialOptions): Promise<number> {
  const store = options.secrets ?? fileSecretStore();
  const removed = await store.delete(name);

  if (!removed.ok) {
    console.error(removed.error.message);

    return 1;
  }

  console.log(
    removed.value ? `Removed stored secret "${name}".` : `Secret "${name}" was not stored locally.`,
  );

  return 0;
}

export async function runAuthToken(): Promise<number> {
  const token = await httpToken();
  console.log(token);

  return 0;
}

export function authModeLabel(entry: ServerAuthStatus): string {
  const parts: string[] = [];

  if (entry.oauth !== undefined) parts.push("oauth");

  if (entry.secrets.length > 0) parts.push("secret");

  if (entry.env.length > 0) parts.push("env");

  return parts.length === 0 ? "none" : parts.join("+");
}

export function authStateLabel(entry: ServerAuthStatus): string {
  if (entry.disabled) return "disabled";

  const missingSecrets = entry.secrets.filter((item) => !item.present).map((item) => item.name);
  const missingEnv = entry.env.filter((item) => !item.present).map((item) => `$${item.name}`);

  if (missingSecrets.length > 0) return `missing secret: ${missingSecrets.join(", ")}`;

  if (missingEnv.length > 0) return `missing env: ${missingEnv.join(", ")}`;

  if (entry.oauth !== undefined) {
    const { status, hasRefreshToken } = entry.oauth;

    if (status === "authorized" || status === "expired") {
      return hasRefreshToken ? `${status} (auto-refresh)` : status;
    }

    return status;
  }

  return "ready";
}

export function credentialOptions(options: CredentialOptions): CredentialOptions {
  const forwarded: CredentialOptions = {};

  if (options.store !== undefined) forwarded.store = options.store;

  if (options.secrets !== undefined) forwarded.secrets = options.secrets;

  if (options.lockDirectory !== undefined) forwarded.lockDirectory = options.lockDirectory;

  return forwarded;
}

async function notifyRunningGateway(port: number, signal: AbortSignal): Promise<void> {
  try {
    const token = await httpToken();
    const reconnected = await httpReconnect(port, token, signal);
    if (reconnected) console.error("Notified running HTTP gateway to reconnect.");
  } catch {
    // No HTTP token or no running HTTP gateway; nothing to notify.
  }
}
