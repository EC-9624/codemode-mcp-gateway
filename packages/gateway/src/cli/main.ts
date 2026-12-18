import type { CredentialOptions } from "../auth/credentials.ts";
import { AuthorizationError } from "../auth/result.ts";
import { GatewayError } from "../errors.ts";
import { commandHelp, parseCommand, type Command } from "./command.ts";
import { outputMode, wrapText } from "./presentation.ts";

/** CLI boundaries render only deliberately public errors. */
export async function main(
  args: readonly string[],
  options: CredentialOptions = {},
): Promise<number> {
  const parsed = parseCommand(args);
  if (!parsed.ok) {
    const topic = parsed.topic === "root" ? "" : " " + parsed.topic;
    console.error(`${parsed.message}\nRun gw help${topic} for usage.`);

    return 2;
  }

  const command = parsed.command;
  if (command.kind === "help") {
    console.log(commandHelp(command.topic, process.stdout.columns ?? 80));

    return 0;
  }

  if (command.kind === "version") {
    const { gatewayVersion } = await import("../version.ts");
    console.log(`gw ${await gatewayVersion()}`);

    return 0;
  }

  using listeners = new DisposableStack();
  const shutdown = new AbortController();
  // Preserve signal identity for exit codes; serving owns cleanup and observes this signal too.
  for (const event of ["SIGINT", "SIGTERM"] as const) {
    const stop = () => shutdown.abort(event);
    process.on(event, stop);
    listeners.defer(() => process.off(event, stop));
  }

  try {
    const signal = shutdown.signal;

    if (command.kind === "auth-token") {
      const { runAuthToken } = await import("./auth.ts");
      const code = await runAuthToken();

      return signal.aborted ? interruptionCode(signal) : code;
    }

    if (command.kind === "auth-unset") {
      const { runAuthUnset } = await import("./auth.ts");

      return await runAuthUnset(command.name, options);
    }

    const { configurationPath } = await import("../config.ts");
    const path = configurationPath(command.path);
    const code = await runCommand(command, path, options, signal);

    return signal.aborted ? interruptionCode(signal) : code;
  } catch (error) {
    if (shutdown.signal.aborted) return interruptionCode(shutdown.signal);

    const message =
      error instanceof GatewayError || error instanceof AuthorizationError
        ? error.message
        : "Gateway command failed. Private diagnostics were not displayed.";

    if (wantsJson(command)) console.log(JSON.stringify({ ok: false, error: { message } }));
    else {
      const mode = outputMode(process.stderr);
      console.error(mode.kind === "terminal" ? wrapText(message, mode.width) : message);
    }

    return 1;
  }
}

type RunnableCommand = Exclude<Command, { kind: "help" | "version" | "auth-token" | "auth-unset" }>;

async function runCommand(
  command: RunnableCommand,
  path: string,
  options: CredentialOptions,
  signal: AbortSignal,
): Promise<number> {
  switch (command.kind) {
    case "init": {
      const { runInit } = await import("./connect.ts");

      return await runInit(path, command, { ...options, signal });
    }

    case "add":
    case "remove":
    case "list":
    case "import": {
      const { runAdd, runRemove, runList, runImport } = await import("./servers.ts");

      if (command.kind === "add") return await runAdd(path, command, { ...options, signal });

      if (command.kind === "remove") return await runRemove(path, command.name);

      if (command.kind === "list") return await runList(path, command.json);

      return await runImport(path, command, { ...options, signal });
    }

    case "auth-status":
    case "auth-login":
    case "auth-logout":
    case "auth-set": {
      const { runAuthStatus, runAuthLogin, runAuthLogout, runAuthSet } = await import("./auth.ts");

      if (command.kind === "auth-status") return await runAuthStatus(path, command.json, options);

      if (command.kind === "auth-login") {
        return await runAuthLogin(path, command, { ...options, signal });
      }

      if (command.kind === "auth-logout") {
        return await runAuthLogout(path, command, options);
      }

      return await runAuthSet(path, command.name, { ...options, signal });
    }

    case "connect": {
      const { runConnect } = await import("./connect.ts");

      return await runConnect(path, command, signal);
    }

    case "status":
    case "tools":
    case "tools-search":
    case "doctor": {
      const { runStatus, runTools, runToolsSearch, runDoctor } = await import("./inspect.ts");

      if (command.kind === "status") return await runStatus(path, command, { ...options, signal });

      if (command.kind === "tools") return await runTools(path, command, { ...options, signal });

      if (command.kind === "tools-search") {
        return await runToolsSearch(path, command, { ...options, signal });
      }

      return await runDoctor(path, command, { ...options, signal });
    }

    case "serve": {
      if (command.transport === "stdio") {
        const { serve } = await import("../stdio/serve.ts");
        await serve(path, { ...options, signal });
      } else {
        const { serveHttp } = await import("../http/serve.ts");
        await serveHttp(path, { ...options, signal });
      }

      return 0;
    }
  }
}

function wantsJson(command: Command): boolean {
  switch (command.kind) {
    case "tools":
      return command.output.kind === "json";
    case "list":
    case "auth-status":
    case "status":
    case "tools-search":
    case "doctor":
      return command.json;
    default:
      return false;
  }
}

function interruptionCode(signal: AbortSignal): number {
  return signal.reason === "SIGTERM" ? 143 : 130;
}
