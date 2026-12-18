import { lstat, stat } from "node:fs/promises";
import type { CredentialOptions } from "../auth/credentials.ts";
import { inspectAuth } from "../auth/status.ts";
import {
  applyClientConfig,
  clientNames,
  readClientServers,
  renderClientConfig,
  type ClientName,
} from "../clients/clients.ts";
import {
  configurationPath,
  type EditableConfiguration,
  readConfiguration,
  readEditableConfiguration,
  writeConfiguration,
} from "../config.ts";
import { GatewayError } from "../errors.ts";
import { httpToken, prepareHttpToken } from "../http/token.ts";
import { hasErrorCode } from "../private-fs.ts";
import type { Command, Transport } from "./command.ts";
import { runAuthLogin, runAuthSet } from "./auth.ts";
import { runAdd, runImport } from "./servers.ts";
import { isInteractive, promptConfirm, promptLine, promptSelect } from "./prompt.ts";

type ConnectCommand = Extract<Command, { kind: "connect" }>;
type InitCommand = Extract<Command, { kind: "init" }>;
type SessionOptions = CredentialOptions & { signal: AbortSignal };

export async function runConnect(
  path: string,
  command: ConnectCommand,
  signal: AbortSignal,
): Promise<number> {
  let port = 4791;

  try {
    const config = await readConfiguration(path);
    port = config.service.port;
  } catch {
    // Allow printing/connecting before servers are added.
  }

  let token: string | undefined;

  if (command.transport === "http" && command.apply) {
    await prepareHttpToken();
    token = await httpToken();
  }

  const executable = resolveExecutable();

  const nonDefaultConfig =
    command.path !== undefined && command.path !== configurationPath() ? path : undefined;

  const connectOptions = {
    transport: command.transport,
    executable,
    port,
    ...(nonDefaultConfig === undefined ? {} : { configPath: nonDefaultConfig }),
    ...(token === undefined ? {} : { token }),
    ...(command.file === undefined ? {} : { targetPath: command.file }),
  };

  const rendered = renderClientConfig(command.client, connectOptions);

  if (!command.apply) {
    console.log(`# ${rendered.client} (${rendered.path})`);
    console.log(rendered.snippet);
    if (command.transport === "http") {
      console.error("\nRun `gw auth token` privately to obtain <your-private-token>.");
    }

    return 0;
  }

  if (!command.yes) {
    if (!isInteractive()) {
      throw new GatewayError(
        `Refusing to edit ${rendered.path} non-interactively without --yes. Review the snippet with gw connect ${command.client} first.`,
      );
    }

    console.error(`Target file: ${rendered.path}\n`);
    console.error(rendered.snippet + "\n");

    const confirmed = await promptConfirm(
      `Merge codemode-mcp-gateway into ${rendered.path}?`,
      true,
      signal,
    );

    if (!confirmed) {
      console.error("Cancelled. No client configuration changed.");

      return 0;
    }
  }

  const applied = await applyClientConfig(command.client, connectOptions);
  console.log(
    `${applied.created ? "Created" : "Updated"} ${rendered.client} configuration at ${applied.path}.`,
  );

  return 0;
}

export async function runInit(
  path: string,
  command: InitCommand,
  options: SessionOptions,
): Promise<number> {
  // Check config target before creating an HTTP token so obstructed paths leave no orphan token.
  const targetState = await inspectInitConfigTarget(path);

  // Only explicit HTTP init validates/creates the HTTP token; validate before writing config.json.
  const preparedToken = command.transport === "http" ? await prepareHttpToken() : undefined;

  const createdConfig = targetState === "missing";
  if (createdConfig) await writeConfiguration(path, { mcp: { servers: {} } });

  let editable: EditableConfiguration | undefined;
  let malformed = false;

  try {
    editable = await readEditableConfiguration(path);
  } catch {
    malformed = true;
  }

  const serverCount = Object.keys(editable?.mcp.servers ?? {}).length;

  if (!isInteractive()) {
    console.log(`${createdConfig ? "Created" : "Kept"} configuration: ${path}`);

    if (preparedToken !== undefined) {
      console.log(
        preparedToken.source === "environment"
          ? "HTTP authentication: using GW_HTTP_TOKEN (not saved)."
          : `${preparedToken.created ? "Created" : "Kept"} private HTTP token: ${preparedToken.path}`,
      );
    }

    if (malformed) {
      console.log(
        "Configuration is not ready (could not parse existing file). Fix it, then run gw doctor.",
      );
    } else if (serverCount === 0) {
      console.log("Next: gw add <name> <url>  or  gw import  (or edit config.json directly)");
    } else {
      console.log(`Configured servers: ${serverCount}. Run gw auth or gw doctor to verify.`);
    }

    console.log("Client setup: gw connect opencode | claude | codex");

    return 0;
  }

  console.error(`${createdConfig ? "Created" : "Using"} configuration: ${path}`);

  const transport =
    command.transport ??
    (await promptSelect<Transport>(
      "Choose how your AI client will connect to gw:",
      [
        {
          label: "stdio (recommended)",
          detail: "zero daemon, zero tokens, dotfile-safe",
          value: "stdio",
        },
        {
          label: "http",
          detail: "shared local gateway across multiple clients",
          value: "http",
        },
      ],
      options.signal,
    )) ??
    "stdio";

  if (transport === "http" && preparedToken === undefined) {
    const token = await prepareHttpToken();
    console.error(
      token.source === "environment"
        ? "Using GW_HTTP_TOKEN."
        : `${token.created ? "Created" : "Using"} private HTTP token at ${token.path}.`,
    );
  }

  if (!malformed && serverCount === 0) {
    const importable = await countImportableServers();

    const action = await promptSelect<"import" | "remote" | "skip">(
      "Add MCP servers to config.json:",
      [
        ...(importable > 0
          ? [
              {
                label: `Import from existing client configs (${importable} found)`,
                value: "import" as const,
              },
            ]
          : []),
        { label: "Add a remote MCP server by URL", value: "remote" as const },
        { label: "Skip (I will edit config.json in my dotfiles)", value: "skip" as const },
      ],
      options.signal,
    );

    if (action === "import") {
      await runImport(
        path,
        {
          kind: "import",
          path: command.path,
          client: undefined,
          file: undefined,
          all: false,
          yes: false,
          force: false,
        },
        options,
      );
    } else if (action === "remote") {
      const name = await promptLine("Server name (e.g. notion)", undefined, options.signal);
      const url = await promptLine("Remote MCP URL", undefined, options.signal);

      if (name !== "" && url !== "") {
        await runAdd(
          path,
          {
            kind: "add",
            path: command.path,
            name,
            force: false,
            target: {
              kind: "remote",
              url,
              headers: [],
              oauth: "auto",
              clientId: undefined,
              clientSecret: undefined,
              scope: undefined,
              probe: true,
              login: true,
            },
          },
          options,
        );
      }
    }
  }

  // Check if any configured server needs secrets or OAuth login on this machine.
  try {
    const config = await readConfiguration(path);
    const authStatuses = await inspectAuth(config, options);

    const pendingSecrets = new Set(
      authStatuses.flatMap((entry) =>
        entry.secrets.filter((secret) => !secret.present).map((secret) => secret.name),
      ),
    );

    for (const secretName of pendingSecrets) {
      if (await promptConfirm(`Set missing secret "${secretName}" now?`, true, options.signal)) {
        await runAuthSet(path, secretName, options);
      }
    }

    const pendingOAuth = authStatuses.filter(
      (entry) => !entry.disabled && entry.oauth !== undefined && !entry.ready,
    );

    if (pendingOAuth.length > 0) {
      const message = `Sign in to ${pendingOAuth.length} OAuth server(s) now?`;
      if (await promptConfirm(message, true, options.signal)) {
        await runAuthLogin(
          path,
          {
            kind: "auth-login",
            path: command.path,
            server: undefined,
            all: true,
            force: false,
          },
          options,
        );
      }
    }
  } catch {
    // Starter config may still have zero servers if user chose to edit manually.
  }

  const clientChoice = await promptSelect<ClientName | "skip">(
    "Connect an AI client?",
    [
      { label: "OpenCode", value: "opencode" },
      { label: "Claude Code", value: "claude" },
      { label: "Codex", value: "codex" },
      { label: "Skip for now", value: "skip" },
    ],
    options.signal,
  );

  if (clientChoice !== undefined && clientChoice !== "skip") {
    const apply = await promptConfirm(
      `Apply directly to your ${clientChoice} config (otherwise print snippet)?`,
      false,
      options.signal,
    );

    await runConnect(
      path,
      {
        kind: "connect",
        path: command.path,
        client: clientChoice,
        transport,
        apply,
        yes: true,
        file: undefined,
      },
      options.signal,
    );
  }

  return 0;
}

async function countImportableServers(): Promise<number> {
  let count = 0;

  for (const client of clientNames) {
    // Ignore unreadable external configs during init discovery.
    const found = await readClientServers(client).catch(() => undefined);

    if (found !== undefined) count += found.servers.length;
  }

  return count;
}

function resolveExecutable(): string {
  const argv0 = process.argv[0];
  if (argv0 !== undefined && (argv0.endsWith("/gw") || argv0 === "gw")) return argv0;

  return "gw";
}

async function inspectInitConfigTarget(path: string): Promise<"exists" | "missing"> {
  try {
    const info = await stat(path);
    if (info.isFile()) return "exists";

    throw new GatewayError(
      "The configuration path must refer to a regular file. Existing paths were not replaced.",
    );
  } catch (cause) {
    if (cause instanceof GatewayError) throw cause;

    if (hasErrorCode(cause, "ENOTDIR")) {
      throw new GatewayError("Could not create the gateway configuration directory.", { cause });
    }

    if (!hasErrorCode(cause, "ENOENT")) throw configInspectionError(cause);
  }

  try {
    await lstat(path);
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return "missing";

    throw configInspectionError(cause);
  }

  throw configInspectionError();
}

function configInspectionError(cause?: unknown): GatewayError {
  const message = "Could not inspect the gateway configuration. Existing paths were not replaced.";

  return cause === undefined ? new GatewayError(message) : new GatewayError(message, { cause });
}
