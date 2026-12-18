import { parseArgs } from "node:util";
import { clientNames, isClientName, type ClientName } from "../clients/clients.ts";
import { toolPageSize, type ToolListOutput } from "./tool-list.ts";
import { wrapText } from "./presentation.ts";

const options = {
  config: { type: "string", short: "c" },
  transport: { type: "string" },
  json: { type: "boolean" },
  all: { type: "boolean" },
  offset: { type: "string" },
  limit: { type: "string" },
  probe: { type: "boolean" },
  force: { type: "boolean" },
  apply: { type: "boolean" },
  yes: { type: "boolean", short: "y" },
  file: { type: "string" },
  header: { type: "string", multiple: true },
  env: { type: "string", multiple: true },
  secret: { type: "string", multiple: true },
  cwd: { type: "string" },
  oauth: { type: "boolean" },
  "no-oauth": { type: "boolean" },
  "client-id": { type: "string" },
  "client-secret": { type: "string" },
  scope: { type: "string" },
  "no-probe": { type: "boolean" },
  "no-login": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

type OptionName = keyof typeof options;

const optionNames = Object.keys(options).filter(isOptionName);

const optionHelp: Readonly<Record<OptionName, string>> = {
  config: "-c, --config <path>       Override the default configuration",
  transport: "    --transport <mode>    Select stdio or http",
  json: "    --json                Print one machine-readable result",
  all: "    --all                 Include every matching item",
  offset: "    --offset <number>     Skip this many tools (default: 0)",
  limit: "    --limit <number>      Maximum search results (default: 10)",
  probe: "    --probe               Connect transiently to test live upstreams",
  force: "    --force               Overwrite existing config or force fresh OAuth",
  apply: "    --apply               Merge entry into the client config file",
  yes: "-y, --yes                 Confirm without prompting",
  file: "    --file <path>         Override the client configuration file path",
  header: "    --header <K=V>        Add an HTTP header (repeatable)",
  env: "    --env <K=V>           Add a local environment variable (repeatable)",
  secret: "    --secret <K=NAME>     Bind a field to {secret:NAME} (repeatable)",
  cwd: "    --cwd <dir>           Working directory for a local server",
  oauth: "    --oauth               Enable OAuth on a remote server",
  "no-oauth": "    --no-oauth            Disable OAuth auto-detection",
  "client-id": "    --client-id <id>      Pre-registered OAuth client ID",
  "client-secret":
    "    --client-secret <ref> OAuth client secret template ({secret:...} or {env:...})",
  scope: "    --scope <scopes>      Explicit OAuth scopes",
  "no-probe": "    --no-probe            Skip probing the URL when adding",
  "no-login": "    --no-login            Skip prompting to sign in after adding",
  help: "-h, --help                Show command help",
  version: "-v, --version             Show the installed version",
};

const commandGroups = [
  "Getting started & servers",
  "Authentication & secrets",
  "Clients",
  "Runtime & inspection",
] as const;

type CommandGroup = (typeof commandGroups)[number];

type CommandDefinition = {
  group: CommandGroup;
  usage: string;
  description: string;
  options: readonly OptionName[];
  examples: readonly string[];
};

const commands = {
  init: {
    group: "Getting started & servers",
    usage: "init [options]",
    description:
      "Guided setup for configuration, servers, auth, and client wiring\nCreates starter config.json if missing. Interactive on a TTY; non-interactive when piped.",
    options: ["config", "transport"],
    examples: ["gw init", "gw init --transport stdio", "gw init --transport http"],
  },
  add: {
    group: "Getting started & servers",
    usage: "add <name> <url | -- <command> [args...]> [options]",
    description:
      "Add an MCP server to config.json\nProbes remote URLs for OAuth automatically unless --no-oauth or --no-probe is set. Use -- before a local server command.",
    options: [
      "config",
      "force",
      "header",
      "env",
      "secret",
      "cwd",
      "oauth",
      "no-oauth",
      "client-id",
      "client-secret",
      "scope",
      "no-probe",
      "no-login",
    ],
    examples: [
      "gw add notion https://mcp.notion.com/mcp",
      "gw add github --secret GITHUB_PERSONAL_ACCESS_TOKEN=github_token -- npx -y @modelcontextprotocol/server-github",
    ],
  },
  remove: {
    group: "Getting started & servers",
    usage: "remove <name> [options]",
    description:
      "Remove an MCP server from config.json\nPreserves dotfile symlinks and unrelated settings.",
    options: ["config"],
    examples: ["gw remove notion"],
  },
  list: {
    group: "Getting started & servers",
    usage: "list [options]",
    description: "List configured MCP servers from config.json",
    options: ["config", "json"],
    examples: ["gw list", "gw list --json"],
  },
  import: {
    group: "Getting started & servers",
    usage: "import [opencode|claude|codex] [options]",
    description:
      "Import MCP server definitions from existing client configs\nExtracts literal secrets into private local storage so config.json stays safe for dotfiles.",
    options: ["config", "file", "all", "yes", "force"],
    examples: ["gw import", "gw import opencode --all", "gw import claude --yes"],
  },
  auth: {
    group: "Authentication & secrets",
    usage: "auth [login|logout|set|unset|token] [options]",
    description:
      "Show auth, secret, and env readiness for every configured server\nRun a subcommand to sign in, manage local secrets, or display the HTTP token.",
    options: ["config", "json"],
    examples: [
      "gw auth",
      "gw auth login notion",
      "gw auth login --all",
      "gw auth set github_token",
    ],
  },
  "auth login": {
    group: "Authentication & secrets",
    usage: "auth login [server] [options]",
    description:
      "Authorize an OAuth upstream\nOpens an interactive picker on a TTY when server is omitted. Use --all to sign in to every server needing OAuth, or --force to re-register.",
    options: ["config", "all", "force"],
    examples: [
      "gw auth login",
      "gw auth login notion",
      "gw auth login --all",
      "gw auth login notion --force",
    ],
  },
  "auth logout": {
    group: "Authentication & secrets",
    usage: "auth logout [server] [options]",
    description: "Remove local OAuth credentials for a server\nDoes not revoke the provider grant.",
    options: ["config"],
    examples: ["gw auth logout notion"],
  },
  "auth set": {
    group: "Authentication & secrets",
    usage: "auth set <name> [options]",
    description:
      "Store a private local secret for {secret:<name>}\nPrompts with hidden input on a TTY or reads one line from stdin when piped.",
    options: ["config"],
    examples: ["gw auth set github_token", "printf '%s' \"$TOKEN\" | gw auth set github_token"],
  },
  "auth unset": {
    group: "Authentication & secrets",
    usage: "auth unset <name>",
    description: "Remove a stored local secret",
    options: [],
    examples: ["gw auth unset github_token"],
  },
  "auth token": {
    group: "Authentication & secrets",
    usage: "auth token",
    description:
      "Print the effective gateway HTTP bearer token (sensitive)\nUses GW_HTTP_TOKEN when set, otherwise the private setup-created token.",
    options: [],
    examples: ["gw auth token"],
  },
  connect: {
    group: "Clients",
    usage: "connect <opencode|claude|codex> [options]",
    description:
      "Print or apply MCP client configuration\nDefaults to print-only stdio (zero secrets, zero daemon). Pass --apply to merge into the client config file.",
    options: ["config", "transport", "apply", "yes", "file"],
    examples: [
      "gw connect opencode",
      "gw connect claude --apply",
      "gw connect codex --transport http --apply",
    ],
  },
  serve: {
    group: "Runtime & inspection",
    usage: "serve [options]",
    description:
      "Run the MCP gateway\nDefaults to foreground HTTP. Use --transport stdio for client-owned processes (stdout is exclusively MCP).",
    options: ["config", "transport"],
    examples: ["gw serve", "gw serve --transport stdio", "gw serve --config ./config.json"],
  },
  status: {
    group: "Runtime & inspection",
    usage: "status [server] [options]",
    description:
      "Inspect gateway and upstream status\nQueries a running HTTP gateway if present, or shows config and auth readiness offline. Pass --probe to test live upstream connections.",
    options: ["config", "probe", "json"],
    examples: ["gw status", "gw status --probe", "gw status notion --json"],
  },
  tools: {
    group: "Runtime & inspection",
    usage: "tools [server] [options]\n  gw tools search <query> [server] [options]",
    description: `Browse available upstream tools or test BM25 search\nShows ${toolPageSize} tools per page from a running HTTP gateway, or pass --probe to connect transiently.`,
    options: ["config", "probe", "json", "all", "offset"],
    examples: [
      "gw tools",
      "gw tools --probe",
      "gw tools notion --offset 50",
      'gw tools search "create issue" --probe',
    ],
  },
  "tools search": {
    group: "Runtime & inspection",
    usage: "tools search <query> [server] [options]",
    description:
      "Test BM25 tool search against live tools\nQueries a running HTTP gateway or connects transiently with --probe.",
    options: ["config", "probe", "limit", "json"],
    examples: ['gw tools search "search pages"', 'gw tools search "issues" github --probe'],
  },
  doctor: {
    group: "Runtime & inspection",
    usage: "doctor [server] [options]",
    description:
      "Validate config.json, check local auth/secrets/env, and probe upstream connections\nReports exact commands to fix any missing credentials or failures.",
    options: ["config", "json"],
    examples: ["gw doctor", "gw doctor notion", "gw doctor --json"],
  },
} as const satisfies Record<string, CommandDefinition>;

type CommandName = keyof typeof commands;
export type HelpTopic = "root" | CommandName;
export type Transport = "http" | "stdio";

export type AddCommand = {
  kind: "add";
  path: string | undefined;
  name: string;
  force: boolean;
  target:
    | {
        kind: "remote";
        url: string;
        headers: readonly string[];
        oauth: "auto" | "enable" | "disable";
        clientId: string | undefined;
        clientSecret: string | undefined;
        scope: string | undefined;
        probe: boolean;
        login: boolean;
      }
    | {
        kind: "local";
        command: [string, ...string[]];
        env: readonly string[];
        secrets: readonly string[];
        cwd: string | undefined;
      };
};

type WithPath = { path: string | undefined };

export type Command =
  | { kind: "help"; topic: HelpTopic }
  | { kind: "version" }
  | (WithPath & { kind: "init"; transport: Transport | undefined })
  | AddCommand
  | (WithPath & { kind: "remove"; name: string })
  | (WithPath & { kind: "list"; json: boolean })
  | (WithPath & {
      kind: "import";
      client: ClientName | undefined;
      file: string | undefined;
      all: boolean;
      yes: boolean;
      force: boolean;
    })
  | (WithPath & { kind: "auth-status"; json: boolean })
  | (WithPath & { kind: "auth-login"; server: string | undefined; all: boolean; force: boolean })
  | (WithPath & { kind: "auth-logout"; server: string | undefined })
  | (WithPath & { kind: "auth-set"; name: string })
  | { kind: "auth-unset"; name: string }
  | { kind: "auth-token" }
  | (WithPath & {
      kind: "connect";
      client: ClientName;
      transport: Transport;
      apply: boolean;
      yes: boolean;
      file: string | undefined;
    })
  | (WithPath & { kind: "serve"; transport: Transport })
  | (WithPath & { kind: "status"; server: string | undefined; probe: boolean; json: boolean })
  | (WithPath & { kind: "tools"; probe: boolean; output: ToolListOutput })
  | (WithPath & {
      kind: "tools-search";
      query: string;
      server: string | undefined;
      probe: boolean;
      limit: number;
      json: boolean;
    })
  | (WithPath & { kind: "doctor"; server: string | undefined; json: boolean });

type Failure = { ok: false; message: string; topic: HelpTopic };
type ParsedCommand = { ok: true; command: Command } | Failure;
type ParsedValue<T> = { ok: true; value: T } | Failure;

export function parseCommand(args: readonly string[]): ParsedCommand {
  if (args.length === 0) return ok({ kind: "help", topic: "root" });

  if (args[0] === "help") return parseHelp(args.slice(1));

  // Preserve everything after `--` verbatim for `gw add <name> -- <cmd> [args...]`.
  const doubleDash = args.indexOf("--");
  const head = doubleDash === -1 ? args : args.slice(0, doubleDash);
  const tail = doubleDash === -1 ? undefined : args.slice(doubleDash + 1);

  if (head[0] === "add" && tail !== undefined && !head.includes("-h") && !head.includes("--help")) {
    return parseAddLocal(head.slice(1), tail);
  }

  let parsed;
  try {
    parsed = parseArgs({ args: [...args], options, strict: true, allowPositionals: true });
  } catch (error) {
    return fail(
      guessTopic(args),
      error instanceof Error ? error.message : "Invalid command arguments.",
    );
  }

  const { values, positionals } = parsed;
  const used = optionNames.filter((name) => values[name] !== undefined);
  const all = values.all === true;
  const json = values.json === true;
  const probe = values.probe === true;
  const force = values.force === true;
  const yes = values.yes === true;

  if (values.help) {
    const topic = resolveHelpTopic(positionals);
    if (used.length > 1) {
      return fail(topic ?? "root", "Do not combine --help with other options.");
    }

    if (topic === undefined) {
      return fail("root", `Unknown help topic ${JSON.stringify(positionals.join(" "))}.`);
    }

    return ok({ kind: "help", topic });
  }

  if (values.version) {
    if (used.length > 1 || positionals.length > 0) {
      return fail("root", "Do not combine --version with commands or other options.");
    }

    return ok({ kind: "version" });
  }

  const first = positionals[0];
  if (first === undefined) {
    if (used.length > 0) return fail("root", `Option --${used[0]} requires a command.`);

    return ok({ kind: "help", topic: "root" });
  }

  const second = positionals[1];
  let name: CommandName;
  let rest: string[];

  if (first === "auth") {
    if (
      second === "login" ||
      second === "logout" ||
      second === "set" ||
      second === "unset" ||
      second === "token"
    ) {
      name = `auth ${second}`;
      rest = positionals.slice(2);
    } else if (second === "list" || second === undefined) {
      name = "auth";
      rest = second === "list" ? positionals.slice(2) : [];
    } else {
      return fail("auth", `Unknown auth subcommand ${JSON.stringify(second)}.`);
    }
  } else if (first === "tools" && (second === "search" || second === "list")) {
    name = second === "search" ? "tools search" : "tools";
    rest = positionals.slice(2);
  } else if (isCommandName(first)) {
    name = first;
    rest = positionals.slice(1);
  } else {
    return fail("root", `Unknown command ${JSON.stringify(first)}.`);
  }

  const spec: CommandDefinition = commands[name];
  const unexpectedOption = used.find((option) => !spec.options.includes(option));
  if (unexpectedOption !== undefined) {
    return fail(name, `${name} does not accept --${unexpectedOption}.`);
  }

  const path = values.config;
  if (path !== undefined && path.trim() === "") {
    return fail(name, "--config requires a non-empty file path.");
  }

  if (name === "init") {
    if (rest.length > 0) return unexpectedArgs(name, rest);

    const transport = parseTransportFlag(name, values.transport, undefined);
    if (!transport.ok) return transport;

    return ok({ kind: "init", path, transport: transport.value });
  }

  if (name === "add") {
    if (rest.length !== 2 || rest[0] === undefined || rest[1] === undefined) {
      return fail(
        name,
        "Use gw add <name> <url> for remote servers or gw add <name> -- <command> [args...] for local servers.",
      );
    }

    if (values.oauth && values["no-oauth"]) {
      return fail(name, "Do not combine --oauth with --no-oauth.");
    }

    if (values.env !== undefined || values.secret !== undefined || values.cwd !== undefined) {
      return fail(
        name,
        "--env, --secret, and --cwd apply to local servers (gw add <name> -- <command>).",
      );
    }

    let oauthMode: "auto" | "enable" | "disable" = "auto";
    if (values.oauth) oauthMode = "enable";
    else if (values["no-oauth"]) oauthMode = "disable";

    return ok({
      kind: "add",
      path,
      name: rest[0],
      force,
      target: {
        kind: "remote",
        url: rest[1],
        headers: values.header ?? [],
        oauth: oauthMode,
        clientId: values["client-id"],
        clientSecret: values["client-secret"],
        scope: values.scope,
        probe: values["no-probe"] !== true,
        login: values["no-login"] !== true,
      },
    });
  }

  if (name === "remove") {
    if (rest.length !== 1 || rest[0] === undefined) {
      return fail(name, "Specify the server name to remove.");
    }

    return ok({ kind: "remove", path, name: rest[0] });
  }

  if (name === "list") {
    return noArgs(name, rest, { kind: "list", path, json });
  }

  if (name === "import") {
    if (rest.length > 1) return unexpectedArgs(name, rest.slice(1));

    const client = rest[0];
    if (client !== undefined && !isClientName(client)) {
      return fail(
        name,
        `Unknown client ${JSON.stringify(client)}. Choose one of: ${clientNames.join(", ")}.`,
      );
    }

    if (values.file !== undefined && client === undefined) {
      return fail(name, "--file requires specifying a client (opencode, claude, or codex).");
    }

    return ok({ kind: "import", path, client, file: values.file, all, yes, force });
  }

  if (name === "auth") {
    return noArgs(name, rest, { kind: "auth-status", path, json });
  }

  if (name === "auth login" || name === "auth logout") {
    if (rest.length > 1) return unexpectedArgs(name, rest.slice(1));

    if (name === "auth logout") {
      return ok({ kind: "auth-logout", path, server: rest[0] });
    }

    if (all && rest[0] !== undefined) {
      return fail(name, "Do not combine --all with a specific server name.");
    }

    return ok({ kind: "auth-login", path, server: rest[0], all, force });
  }

  if (name === "auth set" || name === "auth unset") {
    if (rest.length !== 1 || rest[0] === undefined) {
      return fail(name, `Specify the secret name: gw ${name} <name>.`);
    }

    return ok(
      name === "auth set"
        ? { kind: "auth-set", path, name: rest[0] }
        : { kind: "auth-unset", name: rest[0] },
    );
  }

  if (name === "auth token") {
    return noArgs(name, rest, { kind: "auth-token" });
  }

  if (name === "connect") {
    const client = rest[0];
    if (rest.length !== 1 || client === undefined || !isClientName(client)) {
      return fail(name, `Choose a client: ${clientNames.join(", ")}.`);
    }

    const transport = parseTransportFlag(name, values.transport, "stdio");
    if (!transport.ok) return transport;

    return ok({
      kind: "connect",
      path,
      client,
      transport: transport.value,
      apply: values.apply === true,
      yes,
      file: values.file,
    });
  }

  if (name === "serve") {
    if (rest.length > 0) return unexpectedArgs(name, rest);

    const transport = parseTransportFlag(name, values.transport, "http");
    if (!transport.ok) return transport;

    return ok({ kind: "serve", path, transport: transport.value });
  }

  if (name === "status") {
    const server = parseOptionalServer(name, rest);
    if (!server.ok) return server;

    return ok({ kind: "status", path, server: server.value, probe, json });
  }

  if (name === "tools") {
    const server = parseOptionalServer(name, rest);
    if (!server.ok) return server;

    const output = parseToolListOutput(server.value, values);
    if (!output.ok) return fail(name, output.message);

    return ok({ kind: "tools", path, probe, output: output.output });
  }

  if (name === "tools search") {
    const query = rest[0];
    if (rest.length < 1 || rest.length > 2 || query === undefined || query.trim() === "") {
      return fail(name, "Specify a search query: gw tools search <query> [server].");
    }

    const limit = values.limit === undefined ? 10 : parseIntFlag(values.limit, 1);
    if (limit === undefined) return fail(name, "--limit must be a positive integer.");

    return ok({ kind: "tools-search", path, query, server: rest[1], probe, limit, json });
  }

  const server = parseOptionalServer(name, rest);
  if (!server.ok) return server;

  return ok({ kind: "doctor", path, server: server.value, json });
}

export function commandHelp(topic: HelpTopic, width = 80): string {
  const columns = Math.max(40, width);

  if (topic === "root") {
    const sections = commandGroups.map((group) => {
      const rows = Object.entries(commands).flatMap(([name, spec]) =>
        spec.group === group
          ? [`  ${name.padEnd(16)}${spec.description.split("\n")[0] ?? ""}`]
          : [],
      );

      return `${group}:\n${rows.join("\n")}`;
    });

    return [
      "codemode-mcp-gateway (gw)",
      "",
      "Usage:",
      "  gw <command> [options]",
      "",
      ...sections.flatMap((section) => [section, ""]),
      "Global options:",
      `  ${optionHelp.config}`,
      `  ${optionHelp.help}`,
      `  ${optionHelp.version}`,
      "",
      "Run gw help <command> for focused examples.",
    ].join("\n");
  }

  const spec = commands[topic];
  const opts = [...spec.options, "help" as const].map((option) => `  ${optionHelp[option]}`);

  return [
    `Usage:`,
    `  gw ${spec.usage}`,
    "",
    wrapText(spec.description, columns),
    "",
    "Options:",
    ...opts,
    "",
    "Examples:",
    ...spec.examples.map((example) => `  ${example}`),
  ].join("\n");
}

function ok(command: Command): ParsedCommand {
  return { ok: true, command };
}

function fail(topic: HelpTopic, message: string): Failure {
  return { ok: false, message, topic };
}

function parseAddLocal(headArgs: readonly string[], tail: readonly string[]): ParsedCommand {
  if (tail.length === 0 || tail[0] === undefined || tail[0] === "") {
    return fail("add", "Provide a command after --: gw add <name> -- <command> [args...].");
  }

  let parsed;
  try {
    parsed = parseArgs({ args: [...headArgs], options, strict: true, allowPositionals: true });
  } catch (error) {
    return fail("add", error instanceof Error ? error.message : "Invalid add arguments.");
  }

  const { values, positionals } = parsed;
  const allowed: readonly OptionName[] = ["config", "force", "env", "secret", "cwd"];
  const used = optionNames.filter((name) => values[name] !== undefined);
  const bad = used.find((option) => !allowed.includes(option));
  if (bad !== undefined) return fail("add", `Local gw add does not accept --${bad}.`);

  if (positionals.length !== 1 || positionals[0] === undefined) {
    return fail("add", "Specify one server name before --: gw add <name> -- <command> [args...].");
  }

  if (values.config !== undefined && values.config.trim() === "") {
    return fail("add", "--config requires a non-empty file path.");
  }

  return ok({
    kind: "add",
    path: values.config,
    name: positionals[0],
    force: values.force === true,
    target: {
      kind: "local",
      command: [tail[0], ...tail.slice(1)],
      env: values.env ?? [],
      secrets: values.secret ?? [],
      cwd: values.cwd,
    },
  });
}

function parseHelp(args: readonly string[]): ParsedCommand {
  const topic = resolveHelpTopic(args);
  if (topic === undefined) {
    return fail("root", `Unknown help topic ${JSON.stringify(args.join(" "))}.`);
  }

  return ok({ kind: "help", topic });
}

function noArgs(name: CommandName, rest: readonly string[], command: Command): ParsedCommand {
  return rest.length > 0 ? unexpectedArgs(name, rest) : ok(command);
}

function commandTopic(
  first: string | undefined,
  second: string | undefined,
): CommandName | undefined {
  if (first === undefined) return undefined;

  const candidate = second === undefined ? first : `${first} ${second}`;

  return isCommandName(candidate) ? candidate : undefined;
}

function resolveHelpTopic(args: readonly string[]): HelpTopic | undefined {
  if (args.length === 0) return "root";

  return args.length <= 2 ? commandTopic(args[0], args[1]) : undefined;
}

function guessTopic(args: readonly string[]): HelpTopic {
  const nonFlags = args.filter((arg) => !arg.startsWith("-"));

  return commandTopic(nonFlags[0], nonFlags[1]) ?? commandTopic(nonFlags[0], undefined) ?? "root";
}

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(commands, value);
}

function isOptionName(value: string): value is OptionName {
  return Object.hasOwn(options, value);
}

function parseTransportFlag<T extends Transport | undefined>(
  topic: "init" | "connect" | "serve",
  value: string | undefined,
  defaultValue: T,
): ParsedValue<Transport | T> {
  if (value === undefined) return { ok: true, value: defaultValue };

  if (value === "http" || value === "stdio") return { ok: true, value };

  return fail(
    topic,
    topic === "serve" ? "Transport must be http or stdio." : "Transport must be stdio or http.",
  );
}

function parseIntFlag(value: string, min: 0 | 1): number | undefined {
  const pattern = min === 0 ? /^\d+$/u : /^[1-9]\d*$/u;
  if (!pattern.test(value)) return undefined;

  const parsed = Number(value);

  return Number.isSafeInteger(parsed) && parsed >= min ? parsed : undefined;
}

function parseToolListOutput(
  server: string | undefined,
  values: { json?: boolean; all?: boolean; offset?: string },
): { ok: true; output: ToolListOutput } | { ok: false; message: string } {
  if (values.json && (values.all || values.offset !== undefined)) {
    return { ok: false, message: "Do not combine --json with --all or --offset." };
  }

  if (values.json) return { ok: true, output: { kind: "json", server } };

  if (values.all && values.offset !== undefined) {
    return { ok: false, message: "Do not combine --all with --offset." };
  }

  if (values.all) return { ok: true, output: { kind: "all", server } };

  const offset = values.offset === undefined ? 0 : parseIntFlag(values.offset, 0);
  if (offset === undefined) {
    return { ok: false, message: "--offset must be a non-negative integer." };
  }

  return { ok: true, output: { kind: "page", server, offset } };
}

function parseOptionalServer(
  name: CommandName,
  rest: readonly string[],
): ParsedValue<string | undefined> {
  if (rest.length > 1) return fail(name, `Unexpected argument ${JSON.stringify(rest[1])}.`);

  const server = rest[0];
  if (server?.trim() === "") return fail(name, "Server must be a non-empty name.");

  return { ok: true, value: server };
}

function unexpectedArgs(topic: CommandName, extra: readonly string[]): ParsedCommand {
  return fail(topic, `Unexpected argument ${JSON.stringify(extra[0])}.`);
}
