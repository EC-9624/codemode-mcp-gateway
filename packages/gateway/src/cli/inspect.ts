import { dirname } from "node:path";
import { ToolResult } from "@codemode-mcp-gateway/codemode";
import { ToolCatalog } from "@codemode-mcp-gateway/mcp";
import type { CredentialOptions } from "../auth/credentials.ts";
import { inspectAuth } from "../auth/status.ts";
import { configuredServer, readConfiguration, type Configuration } from "../config.ts";
import { GatewayError } from "../errors.ts";
import { Gateway } from "../gateway.ts";
import { httpStatus, httpTools } from "../http/client.ts";
import { httpToken } from "../http/token.ts";
import type { ServerStatus } from "../server-status.ts";
import type { ToolList } from "../tool-list.ts";
import { authModeLabel, authStateLabel, credentialOptions } from "./auth.ts";
import type { Command } from "./command.ts";
import { outputMode, printTable, withProgress } from "./presentation.ts";
import { formatStatus } from "./status.ts";
import { formatToolList } from "./tool-list.ts";

type CommonOptions = CredentialOptions & { signal: AbortSignal };
type StatusCommand = Extract<Command, { kind: "status" }>;
type ToolsCommand = Extract<Command, { kind: "tools" }>;
type ToolsSearchCommand = Extract<Command, { kind: "tools-search" }>;
type DoctorCommand = Extract<Command, { kind: "doctor" }>;

export async function runStatus(
  path: string,
  command: StatusCommand,
  options: CommonOptions,
): Promise<number> {
  const config = await readConfiguration(path);
  if (options.signal.aborted) return 0;

  if (command.probe) {
    const statuses = await withProgress("Checking upstream connections…", !command.json, () =>
      probeServers(config, path, command.server, options),
    );

    if (options.signal.aborted) return 0;

    const healthy = statuses.every(
      (status) => status.state === "connected" || status.state === "disabled",
    );

    if (command.json) {
      console.log(JSON.stringify({ ok: healthy, mode: "probe", servers: statuses }));
    } else {
      console.log(formatStatus(statuses, outputMode(process.stdout), { kind: "probe" }));
    }

    return healthy ? 0 : 1;
  }

  const running = await tryRunningHttpStatus(config.service.port, options.signal);

  if (running !== undefined) {
    const statuses = selectRunningServers(running.upstreams, command.server);

    if (command.json) {
      console.log(
        JSON.stringify({
          ok: true,
          mode: "http",
          service: running.service,
          sessions: running.sessions,
          servers: statuses,
        }),
      );
    } else {
      console.log(
        formatStatus(statuses, outputMode(process.stdout), {
          kind: "http",
          port: config.service.port,
          status: running,
        }),
      );
    }

    return 0;
  }

  // Offline / stdio mode: show configured servers and auth readiness instead of failing.
  const allAuth = await inspectAuth(config, options);

  const selected =
    command.server === undefined
      ? allAuth
      : allAuth.filter((entry) => entry.server === command.server);

  if (command.server !== undefined && selected.length === 0) {
    throw new GatewayError(`Unknown server ${JSON.stringify(command.server)}.`);
  }

  if (command.json) {
    console.log(JSON.stringify({ ok: true, mode: "offline", servers: selected }));

    return 0;
  }

  const rows = selected.map((entry) => [
    entry.server,
    entry.type,
    authModeLabel(entry),
    authStateLabel(entry),
    entry.nextAction ?? "",
  ]);

  const mode = outputMode(process.stdout);
  if (mode.kind === "terminal") {
    console.log("No HTTP gateway running (offline config + auth status)\n");
  }

  printTable(["SERVER", "TYPE", "AUTH", "STATUS", "NEXT"], rows, mode);
  if (mode.kind === "terminal") {
    console.log("\nRun `gw status --probe` or `gw doctor` to test live upstream connections.");
  }

  return 0;
}

export async function runTools(
  path: string,
  command: ToolsCommand,
  options: CommonOptions,
): Promise<number> {
  const config = await readConfiguration(path);
  const listing = await loadToolList(config, path, command.output.server, command.probe, options);
  const selected = command.output.server;
  const servers = selectRunningServers(listing.servers, selected);
  const tools = listing.tools.filter((tool) => selected === undefined || tool.server === selected);

  if (command.output.kind === "json") {
    console.log(JSON.stringify({ ok: true, tools, servers }));

    return 0;
  }

  const rendered = formatToolList({ tools, servers }, command.output, outputMode(process.stdout));
  if (rendered.stdout !== "") console.log(rendered.stdout);

  if (rendered.stderr !== "") console.error(rendered.stderr);

  return 0;
}

export async function runToolsSearch(
  path: string,
  command: ToolsSearchCommand,
  options: CommonOptions,
): Promise<number> {
  const config = await readConfiguration(path);
  const listing = await loadToolList(config, path, command.server, command.probe, options);

  const filtered = listing.tools.filter(
    (tool) => command.server === undefined || tool.server === command.server,
  );

  // Build an in-memory BM25 catalog from the discovered tool metadata without invoking any tool.
  const catalog = ToolCatalog.create(
    Object.fromEntries(
      filtered.map((tool) => [
        tool.name,
        {
          description: tool.description,
          execute: () => ToolResult.failure("CLI search does not invoke tools."),
        },
      ]),
    ),
  );

  const matches = catalog.search(command.query);

  const page = matches.slice(0, command.limit).map((tool) => ({
    name: tool.name,
    description: tool.description.replace(/\s+/gu, " ").trim(),
  }));

  if (command.json) {
    console.log(
      JSON.stringify({
        ok: true,
        query: command.query,
        total: matches.length,
        tools: page,
      }),
    );

    return 0;
  }

  const mode = outputMode(process.stdout);

  if (page.length === 0) {
    if (mode.kind === "terminal") console.log(`No tools matched ${JSON.stringify(command.query)}.`);

    return 0;
  }

  const rows = page.map((tool) => [tool.name, tool.description]);

  printTable(["TOOL", "DESCRIPTION"], rows, mode);
  if (matches.length > page.length) {
    console.error(`Showing ${page.length} of ${matches.length} matches. Use --limit to see more.`);
  }

  return 0;
}

export async function runDoctor(
  path: string,
  command: DoctorCommand,
  options: CommonOptions,
): Promise<number> {
  const config = await readConfiguration(path);
  if (options.signal.aborted) return 0;

  const authReport = (await inspectAuth(config, options)).filter(
    (entry) => command.server === undefined || entry.server === command.server,
  );

  if (command.server !== undefined && authReport.length === 0) {
    throw new GatewayError(`Unknown server ${JSON.stringify(command.server)}.`);
  }

  const connectivity = await withProgress("Running gateway doctor checks…", !command.json, () =>
    probeServers(config, path, command.server, options),
  );

  if (options.signal.aborted) return 0;

  const authByName = new Map(authReport.map((entry) => [entry.server, entry]));

  const checks = connectivity.map((status) => {
    const auth = authByName.get(status.name);

    return {
      server: status.name,
      state: status.state,
      toolCount: status.toolCount,
      authReady: auth?.ready ?? true,
      authState: auth === undefined ? "unknown" : authStateLabel(auth),
      ...("error" in status ? { error: status.error.message } : {}),
      ...(auth?.nextAction === undefined ? {} : { nextAction: auth.nextAction }),
      ok: status.state === "disabled" || (status.state === "connected" && (auth?.ready ?? true)),
    };
  });

  const allOk = checks.every((check) => check.ok);

  if (command.json) {
    console.log(JSON.stringify({ ok: allOk, configuration: path, checks }));

    return allOk ? 0 : 1;
  }

  const rows = checks.map((check) => [
    check.server,
    check.ok ? "ok" : check.state,
    check.state === "connected" ? String(check.toolCount) : "—",
    check.authState,
    check.nextAction ?? check.error ?? "",
  ]);

  const mode = outputMode(process.stdout);
  if (mode.kind === "terminal") console.log(`Configuration valid: ${path}\n`);

  printTable(["SERVER", "STATUS", "TOOLS", "AUTH", "DETAIL"], rows, mode);

  return allOk ? 0 : 1;
}

async function tryRunningHttpStatus(port: number, signal: AbortSignal) {
  let token: string;
  try {
    token = await httpToken();
  } catch (error) {
    // Missing HTTP token means HTTP mode was not configured; invalid GW_HTTP_TOKEN must still fail.
    if (error instanceof GatewayError && error.message.startsWith("No HTTP token is configured.")) {
      return undefined;
    }

    throw error;
  }

  try {
    return await httpStatus(port, token, signal);
  } catch (error) {
    // Only fall back to offline status when nothing is listening on the loopback port.
    // Auth mismatches (401), redirects, and malformed responses must fail loudly.
    if (isConnectionRefused(error)) return undefined;

    throw error;
  }
}

function isConnectionRefused(error: unknown): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (
      "code" in current &&
      (current.code === "ConnectionRefused" || current.code === "ECONNREFUSED")
    ) {
      return true;
    }

    if (current.message.includes("Unable to connect")) return true;

    current = current.cause;
  }

  return false;
}

async function loadToolList(
  config: Configuration,
  path: string,
  server: string | undefined,
  probe: boolean,
  options: CommonOptions,
): Promise<ToolList> {
  if (!probe) {
    const token = await httpToken();

    return await httpTools(config.service.port, token, options.signal);
  }

  return await withProgress("Connecting to upstreams to list tools…", true, () =>
    withProbedGateway(config, path, server, options, (gateway) => gateway.listTools()),
  );
}

async function probeServers(
  config: Configuration,
  path: string,
  server: string | undefined,
  options: CommonOptions,
): Promise<ServerStatus[]> {
  return withProbedGateway(config, path, server, options, (gateway) => gateway.status());
}

async function withProbedGateway<T>(
  config: Configuration,
  path: string,
  server: string | undefined,
  options: CommonOptions,
  operation: (gateway: Gateway) => T,
): Promise<T> {
  const selected: Configuration =
    server === undefined
      ? config
      : {
          service: config.service,
          sandbox: config.sandbox,
          mcp: { servers: { [server]: configuredServer(config, server) } },
        };

  await using gateway = new Gateway(selected, dirname(path), {
    ...credentialOptions(options),
    signal: options.signal,
  });

  await gateway.start();

  return operation(gateway);
}

function selectRunningServers(statuses: ServerStatus[], name: string | undefined): ServerStatus[] {
  const selected = statuses.filter((status) => name === undefined || status.name === name);
  if (name !== undefined && selected.length === 0)
    throw new GatewayError(`Unknown server ${JSON.stringify(name)} in the running gateway.`);

  return selected;
}
