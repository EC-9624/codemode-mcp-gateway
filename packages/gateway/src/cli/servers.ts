import type { CredentialOptions } from "../auth/credentials.ts";
import { login } from "../auth/login.ts";
import { fileSecretStore, SecretName } from "../auth/secrets.ts";
import { probeRemoteOAuth } from "../auth/status.ts";
import {
  clientNames,
  extractImportedSecrets,
  readClientServers,
  type ImportedServer,
} from "../clients/clients.ts";
import {
  readEditableConfiguration,
  ServerName,
  writeConfiguration,
  type EditableConfiguration,
  type EditableServerConfiguration,
} from "../config.ts";
import { GatewayError } from "../errors.ts";
import type { AddCommand, Command } from "./command.ts";
import { printTable, withProgress } from "./presentation.ts";
import { isInteractive, promptConfirm, promptMultiSelect, promptSecret } from "./prompt.ts";

type SessionOptions = CredentialOptions & { signal: AbortSignal };
type ImportCommand = Extract<Command, { kind: "import" }>;

export async function runAdd(
  path: string,
  command: AddCommand,
  options: SessionOptions,
): Promise<number> {
  if (!ServerName.safeParse(command.name).success || command.name === "__proto__") {
    throw new GatewayError(
      `Invalid server name ${JSON.stringify(command.name)}. Use letters, digits, underscores, or hyphens.`,
    );
  }

  const editable: EditableConfiguration = (await readEditableConfiguration(path)) ?? {
    mcp: { servers: {} },
  };

  if (Object.hasOwn(editable.mcp.servers, command.name) && !command.force) {
    throw new GatewayError(
      `Server ${JSON.stringify(command.name)} already exists in ${path}. Pass --force to replace it.`,
    );
  }

  if (command.target.kind === "local") {
    const environment = parseKeyValueMap(command.target.env, "--env");

    const secretNamesToPrompt: string[] = [];

    for (const pair of command.target.secrets) {
      const parsed = splitKeyValue(pair, "--secret");
      if (!SecretName.safeParse(parsed.value).success) {
        throw new GatewayError(
          `Invalid secret name ${JSON.stringify(parsed.value)} in --secret ${pair}.`,
        );
      }

      environment[parsed.key] = `{secret:${parsed.value}}`;
      secretNamesToPrompt.push(parsed.value);
    }

    const entry: EditableServerConfiguration = {
      type: "local",
      command: command.target.command,
    };

    if (command.target.cwd !== undefined) entry.cwd = command.target.cwd;

    if (Object.keys(environment).length > 0) entry.environment = environment;

    editable.mcp.servers[command.name] = entry;
    await writeConfiguration(path, editable);
    console.log(`Saved local server ${command.name} in ${path}.`);

    const secrets = options.secrets ?? fileSecretStore();

    for (const secretName of secretNamesToPrompt) {
      const existing = await secrets.get(secretName);
      if (existing.ok && existing.value !== undefined) continue;

      if (
        isInteractive() &&
        (await promptConfirm(`Set private secret "${secretName}" now?`, true, options.signal))
      ) {
        const value = await promptSecret(`Enter value for ${secretName}`, options.signal);
        const saved = await secrets.set(secretName, value);
        if (!saved.ok) throw new GatewayError(saved.error.message);

        console.log(`Stored secret "${secretName}".`);
        continue;
      }

      console.log(`Next: gw auth set ${secretName}`);
    }

    return 0;
  }

  const target = command.target;
  const headers = parseKeyValueMap(target.headers, "--header");

  const hasAuthHeader = Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
  let useOAuth = target.oauth === "enable";
  let registrationSupported = true;

  if (target.clientId !== undefined || target.scope !== undefined) useOAuth = true;

  if (target.oauth === "auto" && !hasAuthHeader && !useOAuth && target.probe) {
    const probed = await withProgress(`Probing ${target.url}…`, true, () =>
      probeRemoteOAuth(target.url, options.signal),
    );

    if (probed.kind === "oauth") {
      useOAuth = true;
      registrationSupported = probed.registrationSupported;
      console.error(`Detected OAuth on ${target.url} (issuer: ${probed.issuer}).`);
    } else if (probed.kind === "header-auth") {
      console.error(
        `Server returned 401 without OAuth discovery. Add an auth header if needed, e.g. --header Authorization="Bearer {secret:${command.name}_token}".`,
      );
    } else if (probed.kind === "unreachable") {
      console.error(`Could not probe ${target.url} right now (${probed.message}); saving anyway.`);
    }
  }

  const entry: EditableServerConfiguration = { type: "remote", url: target.url };

  if (Object.keys(headers).length > 0) entry.headers = headers;

  if (target.oauth === "disable") {
    entry.oauth = false;
  } else if (useOAuth) {
    const oauth: { scope?: string; clientId?: string; clientSecret?: string } = {};

    if (target.scope !== undefined) oauth.scope = target.scope;

    if (target.clientId !== undefined) oauth.clientId = target.clientId;

    if (target.clientSecret !== undefined) oauth.clientSecret = target.clientSecret;

    entry.oauth = oauth;
  }

  editable.mcp.servers[command.name] = entry;
  await writeConfiguration(path, editable);
  console.log(`Saved remote server ${command.name} in ${path}.`);

  if (useOAuth && !registrationSupported && target.clientId === undefined) {
    console.log(
      `This server does not advertise dynamic OAuth registration. Add oauth.clientId to "${command.name}" in ${path}, then run gw auth login ${command.name}.`,
    );

    return 0;
  }

  if (useOAuth) {
    if (target.login && isInteractive()) {
      const signIn = await promptConfirm(`Sign in to "${command.name}" now?`, true, options.signal);
      if (signIn) {
        const result = await withProgress("Waiting for upstream authorization…", true, () =>
          login(path, { ...options, server: command.name }),
        );

        if (result.ok) {
          console.log(`Authorized "${command.name}".`);

          return 0;
        }

        console.error(result.error.message);

        return 1;
      }
    }

    console.log(`Next: gw auth login ${command.name}`);
  }

  return 0;
}

export async function runRemove(path: string, name: string): Promise<number> {
  const editable = await readEditableConfiguration(path);
  if (editable === undefined || !Object.hasOwn(editable.mcp.servers, name)) {
    throw new GatewayError(`Unknown server ${JSON.stringify(name)} in ${path}.`);
  }

  delete editable.mcp.servers[name];
  await writeConfiguration(path, editable);
  console.log(`Removed server ${name} from ${path}.`);

  return 0;
}

export async function runList(path: string, json: boolean): Promise<number> {
  const editable = await readEditableConfiguration(path);
  const entries = editable === undefined ? [] : Object.entries(editable.mcp.servers);

  if (json) {
    const servers = entries.map(([name, server]) => ({ name, ...server }));
    console.log(
      JSON.stringify({ ok: true, configuration: path, exists: editable !== undefined, servers }),
    );

    return 0;
  }

  if (entries.length === 0) {
    console.log(
      editable === undefined
        ? `No configuration found at ${path}. Run gw init or gw add <name> <url>.`
        : `No servers configured in ${path}. Run gw add <name> <url> or gw import.`,
    );

    return 0;
  }

  const rows = entries.map(([name, server]) => [
    name,
    server.type,
    server.type === "remote" ? server.url : server.command.join(" "),
    serverAuthLabel(server),
    server.disabled ? "disabled" : "enabled",
  ]);

  printTable(["SERVER", "TYPE", "TARGET", "AUTH", "STATE"], rows);

  return 0;
}

export async function runImport(
  path: string,
  command: ImportCommand,
  options: SessionOptions,
): Promise<number> {
  const targets = command.client === undefined ? clientNames : [command.client];

  const discovered: ImportedServer[] = [];
  const skipped: string[] = [];

  for (const client of targets) {
    const location = command.file === undefined ? {} : { targetPath: command.file };
    const found = await readClientServers(client, location);
    discovered.push(...found.servers);
    skipped.push(...found.skipped.map((name) => `${client}:${name}`));
  }

  if (discovered.length === 0) {
    console.log("No importable MCP servers found.");

    return 0;
  }

  let selected: ImportedServer[];

  if (command.all || command.yes) {
    selected = discovered;
  } else if (isInteractive()) {
    selected = await promptMultiSelect(
      "Select MCP servers to import into config.json:",
      discovered.map((entry) => ({
        label: `${entry.name} (${entry.client})`,
        detail: entry.server.type === "remote" ? entry.server.url : entry.server.command.join(" "),
        value: entry,
      })),
      options.signal,
    );
  } else {
    console.log(`Found ${discovered.length} importable server(s):`);
    for (const entry of discovered) console.log(`  - ${entry.name} (${entry.client})`);

    console.log("Re-run with --all to import non-interactively.");

    return 0;
  }

  if (selected.length === 0) {
    console.log("No servers selected.");

    return 0;
  }

  const editable: EditableConfiguration = (await readEditableConfiguration(path)) ?? {
    mcp: { servers: {} },
  };

  const secretStore = options.secrets ?? fileSecretStore();
  const importedNames: string[] = [];
  const extractedSecretNames: string[] = [];
  const existingSkipped: string[] = [];

  for (const entry of selected) {
    if (Object.hasOwn(editable.mcp.servers, entry.name) && !command.force) {
      existingSkipped.push(entry.name);
      continue;
    }

    const sanitized = extractImportedSecrets(entry.name, entry.server);

    for (const secret of sanitized.secrets) {
      const saved = await secretStore.set(secret.secretName, secret.value);
      if (!saved.ok) throw new GatewayError(saved.error.message);

      extractedSecretNames.push(secret.secretName);
    }

    editable.mcp.servers[entry.name] = sanitized.server;
    importedNames.push(entry.name);
  }

  if (importedNames.length > 0) {
    await writeConfiguration(path, editable);
    console.log(
      `Imported ${importedNames.length} server(s) into ${path}: ${importedNames.join(", ")}.`,
    );
  }

  if (extractedSecretNames.length > 0) {
    console.log(
      `Extracted ${extractedSecretNames.length} literal secret(s) into private local storage: ${extractedSecretNames.join(", ")}.`,
    );
  }

  if (existingSkipped.length > 0) {
    console.error(
      `Skipped existing server(s) (pass --force to overwrite): ${existingSkipped.join(", ")}.`,
    );
  }

  if (skipped.length > 0) {
    console.error(`Skipped unsupported entries: ${skipped.join(", ")}.`);
  }

  console.log("Next: run gw auth to check credentials or gw doctor to verify connections.");

  return 0;
}

function parseKeyValueMap(pairs: readonly string[], flag: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const pair of pairs) {
    const parsed = splitKeyValue(pair, flag);
    values[parsed.key] = parsed.value;
  }

  return values;
}

function splitKeyValue(input: string, flag: string): { key: string; value: string } {
  const index = input.indexOf("=");
  if (index <= 0) {
    throw new GatewayError(`${flag} expects KEY=VALUE (got ${JSON.stringify(input)}).`);
  }

  return { key: input.slice(0, index), value: input.slice(index + 1) };
}

function serverAuthLabel(server: EditableServerConfiguration): string {
  if (server.type === "remote") {
    if (server.oauth) return server.oauth.clientId === undefined ? "oauth" : "oauth (client)";

    if (server.headers !== undefined && Object.keys(server.headers).length > 0) return "headers";

    return "none";
  }

  if (server.environment !== undefined && Object.keys(server.environment).length > 0) return "env";

  return "none";
}
