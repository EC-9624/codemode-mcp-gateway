import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { ServerName, type EditableServerConfiguration } from "../config.ts";
import { GatewayError } from "../errors.ts";
import { hasErrorCode, writeAtomicPreservingSymlink } from "../private-fs.ts";

export const clientNames = ["opencode", "claude", "codex"] as const;
export type ClientName = (typeof clientNames)[number];

export type ImportedServer = {
  readonly name: string;
  readonly client: ClientName;
  readonly server: EditableServerConfiguration;
};

export type ExtractedSecret = {
  readonly secretName: string;
  readonly field: string;
  readonly value: string;
};

export type ClientSnippet = {
  readonly client: ClientName;
  readonly path: string;
  readonly format: "json" | "toml";
  readonly snippet: string;
  readonly entryName: "codemode-mcp-gateway";
};

export type ConnectOptions = {
  readonly transport: "stdio" | "http";
  readonly executable?: string;
  readonly configPath?: string;
  readonly port?: number;
  readonly token?: string;
  readonly targetPath?: string;
  readonly home?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
};

export type ClientLocationOptions = {
  readonly targetPath?: string;
  readonly home?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
};

const SELF_NAMES = new Set(["codemode-mcp-gateway", "gw"]);

export function isClientName(value: string): value is ClientName {
  return clientNames.some((candidate) => candidate === value);
}

/** Resolve the standard user-level configuration file for a supported MCP client. */
export function clientConfigPath(client: ClientName, options: ClientLocationOptions = {}): string {
  if (options.targetPath !== undefined) return resolve(options.targetPath);

  const home = options.home ?? homedir();
  const env = options.environment ?? process.env;

  if (client === "claude") return join(home, ".claude.json");

  if (client === "codex") {
    const base = absoluteDirOr(env.CODEX_HOME, join(home, ".codex"));

    return join(base, "config.toml");
  }

  const configBase = absoluteDirOr(env.XDG_CONFIG_HOME, join(home, ".config"));
  const jsonPath = join(configBase, "opencode", "opencode.json");
  const jsoncPath = join(configBase, "opencode", "opencode.jsonc");

  if (!existsSync(jsonPath) && existsSync(jsoncPath)) return jsoncPath;

  return jsonPath;
}

function absoluteDirOr(value: string | undefined, fallback: string): string {
  return value !== undefined && value !== "" && isAbsolute(value) ? value : fallback;
}

/** Read importable MCP server definitions from an existing OpenCode, Claude Code, or Codex config. */
export async function readClientServers(
  client: ClientName,
  options: ClientLocationOptions = {},
): Promise<{ path: string; exists: boolean; servers: ImportedServer[]; skipped: string[] }> {
  const path = clientConfigPath(client, options);
  let text: string;

  try {
    text = await readFile(path, "utf8");
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return { path, exists: false, servers: [], skipped: [] };

    throw new GatewayError(`Could not read ${client} configuration at ${path}.`, { cause });
  }

  if (client === "codex") {
    let parsed: unknown;
    try {
      parsed = Bun.TOML.parse(text);
    } catch (cause) {
      throw new GatewayError(`Could not parse Codex TOML configuration at ${path}.`, { cause });
    }

    const table = isRecord(parsed) && isRecord(parsed.mcp_servers) ? parsed.mcp_servers : undefined;

    return extractServers(client, path, table);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(client === "opencode" ? scanJsonc(text).text : text);
  } catch (cause) {
    throw new GatewayError(`Could not parse ${client} JSON configuration at ${path}.`, { cause });
  }

  if (client === "claude") {
    const table = isRecord(parsed) && isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;

    return extractServers(client, path, table);
  }

  if (!isRecord(parsed) || !isRecord(parsed.mcp)) {
    return extractServers(client, path, undefined);
  }

  const table = isRecord(parsed.mcp.servers) ? parsed.mcp.servers : parsed.mcp;

  return extractServers(client, path, table);
}

/**
 * Replace literal secret-looking header/environment values with `{secret:<name>}` references
 * so imported configurations stay safe to commit in dotfiles.
 */
export function extractImportedSecrets(
  serverName: string,
  server: EditableServerConfiguration,
): { server: EditableServerConfiguration; secrets: ExtractedSecret[] } {
  const secrets: ExtractedSecret[] = [];
  const used = new Set<string>();

  const reserveName = (key: string) => {
    const base = `${serverName}_${key}`
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^[^a-z_]+/g, "s_")
      .slice(0, 56);

    let candidate = base || "secret";
    let counter = 2;

    while (used.has(candidate)) {
      candidate = `${base}_${counter}`;
      counter++;
    }

    used.add(candidate);

    return candidate;
  };

  if (server.type === "local") {
    if (server.environment === undefined) return { server, secrets };

    const environment: Record<string, string> = {};

    for (const [key, value] of Object.entries(server.environment)) {
      if (looksLikeSecretField(key, value)) {
        const secretName = reserveName(key);
        secrets.push({ secretName, field: key, value });
        environment[key] = `{secret:${secretName}}`;
      } else {
        environment[key] = value;
      }
    }

    return { server: { ...server, environment }, secrets };
  }

  if (server.headers === undefined) return { server, secrets };

  const headers: Record<string, string> = {};

  for (const [header, value] of Object.entries(server.headers)) {
    if (looksLikeSecretHeader(header, value)) {
      const bearer = value.match(/^(Bearer\s+)(.+)$/i);
      const secretName = reserveName(header);

      if (bearer?.[1] !== undefined && bearer[2] !== undefined) {
        secrets.push({ secretName, field: header, value: bearer[2] });
        headers[header] = `${bearer[1]}{secret:${secretName}}`;
      } else {
        secrets.push({ secretName, field: header, value });
        headers[header] = `{secret:${secretName}}`;
      }
    } else {
      headers[header] = value;
    }
  }

  return { server: { ...server, headers }, secrets };
}

/** Render the client configuration snippet for OpenCode, Claude Code, or Codex. */
export function renderClientConfig(client: ClientName, options: ConnectOptions): ClientSnippet {
  const path = clientConfigPath(client, options);

  if (client === "codex") {
    const connection = connectionSettings(options);

    const lines =
      options.transport === "stdio"
        ? [
            "[mcp_servers.codemode-mcp-gateway]",
            `command = ${tomlString(connection.executable)}`,
            `args = [${connection.stdioArgs.map(tomlString).join(", ")}]`,
          ]
        : [
            "[mcp_servers.codemode-mcp-gateway]",
            `url = ${tomlString(`http://127.0.0.1:${connection.port}/mcp`)}`,
            `http_headers = { Authorization = ${tomlString(`Bearer ${connection.token}`)} }`,
            "startup_timeout_sec = 60",
            "tool_timeout_sec = 60",
          ];

    return {
      client,
      path,
      format: "toml",
      entryName: "codemode-mcp-gateway",
      snippet: lines.join("\n"),
    };
  }

  return {
    client,
    path,
    format: "json",
    entryName: "codemode-mcp-gateway",
    snippet: JSON.stringify(jsonClientConfig(client, options), null, 2),
  };
}

/**
 * Merge `codemode-mcp-gateway` into a client's configuration file while preserving
 * unrelated settings and dotfile symlinks.
 */
export async function applyClientConfig(
  client: ClientName,
  options: ConnectOptions,
): Promise<{ path: string; created: boolean }> {
  const path = clientConfigPath(client, options);

  let existingText: string | undefined;
  try {
    existingText = await readFile(path, "utf8");
  } catch (cause) {
    if (!hasErrorCode(cause, "ENOENT")) {
      throw new GatewayError(`Could not read ${client} configuration at ${path}.`, { cause });
    }
  }

  const created = existingText === undefined;

  if (client === "codex") {
    const next = mergeCodexToml(existingText ?? "", renderClientConfig(client, options).snippet);
    await writeClientConfig(path, next);

    return { path, created };
  }

  if (
    path.endsWith(".jsonc") &&
    existingText !== undefined &&
    scanJsonc(existingText).hasComments
  ) {
    throw new GatewayError(
      `Refusing to rewrite ${path} because it contains JSONC comments. Paste the snippet printed by gw connect opencode manually.`,
    );
  }

  let root: Record<string, unknown> = {};

  if (existingText !== undefined && existingText.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingText);
    } catch (cause) {
      throw new GatewayError(`Could not parse existing JSON in ${path}.`, { cause });
    }

    if (!isRecord(parsed)) {
      throw new GatewayError(`Expected a JSON object in ${path}.`);
    }

    root = { ...parsed };
  }

  if (client === "claude") {
    const currentServers = isRecord(root.mcpServers) ? { ...root.mcpServers } : {};
    root.mcpServers = {
      ...currentServers,
      "codemode-mcp-gateway": jsonClientEntry(client, options),
    };
  } else {
    const currentMcp = isRecord(root.mcp) ? { ...root.mcp } : {};
    const currentServers = isRecord(currentMcp.servers) ? { ...currentMcp.servers } : {};
    root.mcp = {
      ...currentMcp,
      servers: {
        ...currentServers,
        "codemode-mcp-gateway": jsonClientEntry(client, options),
      },
    };
  }

  await writeClientConfig(path, JSON.stringify(root, null, 2) + "\n");

  return { path, created };
}

function connectionSettings(options: ConnectOptions) {
  return {
    executable: options.executable ?? "gw",
    port: options.port ?? 4791,
    token: options.token ?? "<your-private-token>",
    stdioArgs: [
      "serve",
      "--transport",
      "stdio",
      ...(options.configPath === undefined ? [] : ["--config", options.configPath]),
    ],
  };
}

function jsonClientEntry(
  client: "opencode" | "claude",
  options: ConnectOptions,
): Record<string, unknown> {
  const connection = connectionSettings(options);
  const url = `http://127.0.0.1:${connection.port}/mcp`;
  const headers = { Authorization: `Bearer ${connection.token}` };

  if (options.transport === "stdio") {
    return client === "opencode"
      ? { type: "local", command: [connection.executable, ...connection.stdioArgs] }
      : { type: "stdio", command: connection.executable, args: connection.stdioArgs };
  }

  return client === "opencode" ? { type: "remote", url, headers } : { type: "http", url, headers };
}

function jsonClientConfig(
  client: "opencode" | "claude",
  options: ConnectOptions,
): Record<string, unknown> {
  const entry = jsonClientEntry(client, options);
  const servers = { "codemode-mcp-gateway": entry };

  return client === "claude" ? { mcpServers: servers } : { mcp: { servers } };
}

function extractServers(
  client: ClientName,
  path: string,
  table: Record<string, unknown> | undefined,
) {
  const servers: ImportedServer[] = [];
  const skipped: string[] = [];

  if (table === undefined) return { path, exists: true, servers, skipped };

  for (const [rawName, entry] of Object.entries(table)) {
    if (SELF_NAMES.has(rawName) || !isRecord(entry)) continue;

    const name = normalizeServerName(rawName);
    if (name === undefined) {
      skipped.push(rawName);
      continue;
    }

    const mapped = mapGenericServerEntry(entry);
    if (mapped === undefined) {
      skipped.push(rawName);
      continue;
    }

    servers.push({ name, client, server: mapped });
  }

  return { path, exists: true, servers, skipped };
}

function mapGenericServerEntry(
  entry: Record<string, unknown>,
): EditableServerConfiguration | undefined {
  const disabled = typeof entry.disabled === "boolean" ? entry.disabled : undefined;

  if (typeof entry.url === "string" && URL.canParse(entry.url)) {
    const parsedUrl = new URL(entry.url);
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") return undefined;

    const headers = stringRecord(entry.headers) ?? stringRecord(entry.http_headers);

    const server: EditableServerConfiguration = {
      type: "remote",
      url: entry.url,
    };

    if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;

    if (entry.oauth === false) {
      server.oauth = false;
    } else if (isRecord(entry.oauth)) {
      const oauth: { scope?: string; clientId?: string; clientSecret?: string } = {};
      if (typeof entry.oauth.scope === "string" && entry.oauth.scope.trim() !== "")
        oauth.scope = entry.oauth.scope.trim();

      if (typeof entry.oauth.clientId === "string" && entry.oauth.clientId.trim() !== "")
        oauth.clientId = entry.oauth.clientId.trim();

      if (
        oauth.clientId !== undefined &&
        typeof entry.oauth.clientSecret === "string" &&
        entry.oauth.clientSecret !== ""
      )
        oauth.clientSecret = entry.oauth.clientSecret;

      server.oauth = oauth;
    }

    if (disabled !== undefined) server.disabled = disabled;

    return server;
  }

  let command: [string, ...string[]] | undefined;

  if (Array.isArray(entry.command)) {
    const items = entry.command.filter((item): item is string => typeof item === "string");
    const head = items[0];
    if (head !== undefined && head.length > 0) command = [head, ...items.slice(1)];
  } else if (typeof entry.command === "string" && entry.command.length > 0) {
    const args = Array.isArray(entry.args)
      ? entry.args.filter((item): item is string => typeof item === "string")
      : [];

    command = [entry.command, ...args];
  }

  if (command === undefined) return undefined;

  const environment = stringRecord(entry.environment) ?? stringRecord(entry.env);
  const server: EditableServerConfiguration = { type: "local", command };

  if (typeof entry.cwd === "string" && entry.cwd !== "") server.cwd = entry.cwd;

  if (environment !== undefined && Object.keys(environment).length > 0)
    server.environment = environment;

  if (disabled !== undefined) server.disabled = disabled;

  return server;
}

function normalizeServerName(raw: string): string | undefined {
  const candidate = raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (candidate === "" || candidate === "__proto__") return undefined;

  return ServerName.safeParse(candidate).success ? candidate : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;

  const result: Record<string, string> = {};

  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }

  return result;
}

const templateReference = /\{(env|secret):[A-Za-z_][A-Za-z0-9_-]*\}/;

function isPlainSecretValue(value: string): boolean {
  return value !== "" && !templateReference.test(value);
}

function looksLikeSecretField(key: string, value: string): boolean {
  return (
    isPlainSecretValue(value) &&
    /(token|secret|key|password|passwd|auth|credential|cookie)/i.test(key)
  );
}

function looksLikeSecretHeader(header: string, value: string): boolean {
  return isPlainSecretValue(value) && /(token|secret|key|auth)/i.test(header);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function mergeCodexToml(existing: string, section: string): string {
  const headerPattern = /^\[mcp_servers\.(?:"codemode-mcp-gateway"|codemode-mcp-gateway)\]\s*$/m;
  const match = headerPattern.exec(existing);

  if (match === null) {
    const trimmed = existing.trimEnd();

    return trimmed === "" ? section + "\n" : `${trimmed}\n\n${section}\n`;
  }

  const start = match.index;
  const rest = existing.slice(start + match[0].length);
  const nextSection = /^\s*\[/m.exec(rest);
  const end = nextSection === null ? existing.length : start + match[0].length + nextSection.index;

  const before = existing.slice(0, start).trimEnd();
  const after = existing.slice(end).trimStart();

  const parts = [before, section, after].filter((part) => part !== "");

  return parts.join("\n\n") + "\n";
}

/** Strip line/block comments and trailing commas from JSONC while reporting comment presence. */
function scanJsonc(text: string): { text: string; hasComments: boolean } {
  let out = "";
  let hasComments = false;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index++) {
    const ch = text[index];
    const next = text[index + 1];

    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;

      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      hasComments = true;
      while (index < text.length && text[index] !== "\n") index++;

      if (index < text.length) out += "\n";

      continue;
    }

    if (ch === "/" && next === "*") {
      hasComments = true;
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index++;

      index++;
      continue;
    }

    out += ch;
  }

  return { text: out.replace(/,\s*([}\]])/g, "$1"), hasComments };
}

async function writeClientConfig(path: string, content: string): Promise<void> {
  await writeAtomicPreservingSymlink(path, content, {
    temporaryPrefix: ".cmg-client-",
    symlinkTargetError: (target) => `Symlink target at ${target} is not a regular file.`,
    notRegularFileError: (target) => `Client configuration path ${target} is not a regular file.`,
    inspectError: (target) => `Could not inspect client configuration at ${target}.`,
    writeError: (target) => `Could not update client configuration at ${target}.`,
  });
}
