import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { SandboxLimits } from "@codemode-mcp-gateway/codemode";
import { GatewayError } from "./errors.ts";
import { hasErrorCode, writeAtomicPreservingSymlink } from "./private-fs.ts";

const oauthConfig = z
  .strictObject({
    scope: z.string().trim().min(1).optional(),
    clientId: z.string().trim().min(1).optional(),
    clientSecret: z.string().min(1).optional(),
  })
  .superRefine((value, context) => {
    if (value.clientSecret !== undefined && value.clientId === undefined) {
      context.addIssue({
        code: "custom",
        path: ["clientSecret"],
        message: "OAuth clientSecret requires clientId.",
      });
    }
  });

const localFields = {
  type: z.literal("local"),
  command: z.tuple([z.string().min(1)]).rest(z.string()),
  cwd: z.string().optional(),
  environment: z.record(z.string(), z.string()).optional(),
};

const remoteFields = {
  type: z.literal("remote"),
  url: z.url({ protocol: /^https?$/ }),
  headers: z.record(z.string(), z.string()).optional(),
  oauth: z.union([z.literal(false), oauthConfig]).optional(),
};

const local = z.strictObject({
  ...localFields,
  disabled: z.boolean().default(false),
});

const remote = z
  .strictObject({
    ...remoteFields,
    disabled: z.boolean().default(false),
  })
  .superRefine(validateRemoteOAuth);

export const ServerName = z.string().regex(/^[a-zA-Z0-9_-]+$/);

export const ServerConfiguration = z.discriminatedUnion("type", [local, remote]);
export type ServerConfiguration = z.infer<typeof ServerConfiguration>;

const serverEntries = z
  .record(ServerName, ServerConfiguration)
  .refine((value) => Object.keys(value).length > 0, "Configure at least one MCP server.");

// Zod drops this key before record validation; reject it before parsing can hide an upstream.
const servers = withProtoKeyGuard(serverEntries);

const sandboxFields = {
  timeoutMs: limit(SandboxLimits.timeoutMs),
  totalTimeoutMs: limit(SandboxLimits.totalTimeoutMs),
  memoryLimitBytes: limit(SandboxLimits.memoryLimitBytes),
  maxStackSizeBytes: limit(SandboxLimits.maxStackSizeBytes),
  maxSourceBytes: limit(SandboxLimits.maxSourceBytes),
  maxOutputBytes: limit(SandboxLimits.maxOutputBytes),
  maxToolCalls: limit(SandboxLimits.maxToolCalls),
  maxConcurrentToolCalls: limit(SandboxLimits.maxConcurrentToolCalls),
  maxConcurrentExecutions: limit(SandboxLimits.maxConcurrentExecutions),
};

const sandbox = z
  .strictObject({
    timeoutMs: limit(SandboxLimits.timeoutMs).default(30_000),
    totalTimeoutMs: limit(SandboxLimits.totalTimeoutMs).default(60_000),
    memoryLimitBytes: defaultLimit(SandboxLimits.memoryLimitBytes),
    maxStackSizeBytes: defaultLimit(SandboxLimits.maxStackSizeBytes),
    maxSourceBytes: defaultLimit(SandboxLimits.maxSourceBytes),
    maxOutputBytes: limit(SandboxLimits.maxOutputBytes).default(16 * 1024 * 1024),
    maxToolCalls: defaultLimit(SandboxLimits.maxToolCalls),
    maxConcurrentToolCalls: defaultLimit(SandboxLimits.maxConcurrentToolCalls),
    maxConcurrentExecutions: defaultLimit(SandboxLimits.maxConcurrentExecutions),
  })
  .prefault({});

export const Configuration = z.strictObject({
  $schema: z.string().min(1).optional(),
  mcp: z.strictObject({ servers }),
  sandbox,
  service: z.strictObject({ port: z.number().int().min(1).max(65535).default(4791) }).prefault({}),
});

export type Configuration = z.infer<typeof Configuration>;
export type ConfigurationInput = z.input<typeof Configuration>;

/** Editable config schema that preserves sparse dotfile JSON and allows an empty starter map. */
const editableLocal = z.strictObject({
  ...localFields,
  disabled: z.boolean().optional(),
});

const editableRemote = z
  .strictObject({
    ...remoteFields,
    disabled: z.boolean().optional(),
  })
  .superRefine(validateRemoteOAuth);

const editableServer = z.discriminatedUnion("type", [editableLocal, editableRemote]);
const editableServers = withProtoKeyGuard(z.record(ServerName, editableServer));

const editableSandbox = z.strictObject(sandboxFields).partial();

const editableConfiguration = z.strictObject({
  $schema: z.string().min(1).optional(),
  mcp: z.strictObject({ servers: editableServers }),
  sandbox: editableSandbox.optional(),
  service: z.strictObject({ port: z.number().int().min(1).max(65535).optional() }).optional(),
});

export type EditableServerConfiguration = z.infer<typeof editableServer>;
export type EditableConfiguration = z.infer<typeof editableConfiguration>;

/** Explicit paths win. XDG paths must be absolute; cwd is never searched implicitly. */
export function configurationPath(
  path?: string,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  if (path !== undefined) return resolve(path);

  const xdg = environment.XDG_CONFIG_HOME;
  if (xdg !== undefined && xdg !== "" && !isAbsolute(xdg)) {
    throw new GatewayError("XDG_CONFIG_HOME must be an absolute path.");
  }

  return join(xdg || join(home, ".config"), "codemode-mcp-gateway", "config.json");
}

/** Resolve login/logout targets without guessing between accounts. */
export function authenticationTarget(
  config: Configuration,
  server?: string,
): { name: string; config: ServerConfiguration } {
  if (server !== undefined) return { name: server, config: configuredServer(config, server) };

  const candidates = Object.entries(config.mcp.servers).filter(
    (entry) => entry[1].type === "remote" && entry[1].oauth,
  );

  if (candidates.length !== 1 || candidates[0] === undefined) {
    throw new GatewayError(
      "Select an OAuth server with gw auth login <server> or gw auth logout <server>.",
    );
  }

  return { name: candidates[0][0], config: candidates[0][1] };
}

/** Explicit lookup shared by diagnostics and credential commands. */
export function configuredServer(config: Configuration, name: string): ServerConfiguration {
  const selected = Object.hasOwn(config.mcp.servers, name) ? config.mcp.servers[name] : undefined;
  if (selected !== undefined) return selected;

  throw new GatewayError(`Unknown server ${JSON.stringify(name)}.`);
}

/** File parsing is shared by serving and the explicit credential commands. */
export async function readConfiguration(path: string): Promise<Configuration> {
  let input: unknown;
  try {
    input = await Bun.file(path).json();
  } catch (cause) {
    throw new GatewayError(`Could not read configuration JSON at ${path}.`, { cause });
  }

  const parsed = Configuration.safeParse(input);
  if (!parsed.success) throw new GatewayError("Invalid CMG configuration: " + parsed.error.message);

  return parsed.data;
}

/** Read an existing configuration file for CLI edits, allowing an empty starter server map. */
export async function readEditableConfiguration(
  path: string,
): Promise<EditableConfiguration | undefined> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return undefined;

    throw new GatewayError(`Could not read configuration JSON at ${path}.`, { cause });
  }

  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (cause) {
    throw new GatewayError(`Could not parse configuration JSON at ${path}.`, { cause });
  }

  const parsed = editableConfiguration.safeParse(input);
  if (!parsed.success) throw new GatewayError("Invalid CMG configuration: " + parsed.error.message);

  return parsed.data;
}

/**
 * Atomically write clean formatted JSON while preserving dotfile symlinks.
 * Follows an existing symlink target so managed dotfiles remain linked.
 */
export async function writeConfiguration(
  path: string,
  config: EditableConfiguration,
): Promise<string> {
  const parsed = editableConfiguration.safeParse(config);
  if (!parsed.success) throw new GatewayError("Invalid CMG configuration: " + parsed.error.message);

  return writeAtomicPreservingSymlink(path, JSON.stringify(config, null, 2) + "\n", {
    temporaryPrefix: ".config-",
    symlinkTargetError: () => "The configuration symlink must point to a regular file.",
    notRegularFileError: () => "The configuration path must refer to a regular file.",
    inspectError: (inspectedPath) => `Could not inspect configuration path ${inspectedPath}.`,
    directoryError: "Could not create the gateway configuration directory.",
    writeError: (target) => `Could not write configuration JSON at ${target}.`,
  });
}

const templatePattern = /\{(env|secret):([A-Za-z_][A-Za-z0-9_-]*)\}/g;

export type TemplateReferences = {
  readonly env: readonly string[];
  readonly secrets: readonly string[];
};

/** Inspect all {env:NAME} and {secret:NAME} references declared by a server without resolving values. */
export function referencedTemplates(upstream: ServerConfiguration): TemplateReferences {
  const env = new Set<string>();
  const secrets = new Set<string>();

  const collect = (template: string) => {
    for (const match of template.matchAll(templatePattern)) {
      const kind = match[1];
      const name = match[2];
      if (name === undefined) continue;

      if (kind === "env") env.add(name);
      else if (kind === "secret") secrets.add(name);
    }
  };

  if (upstream.type === "local") {
    for (const value of Object.values(upstream.environment ?? {})) collect(value);
  } else {
    for (const value of Object.values(upstream.headers ?? {})) collect(value);

    if (upstream.oauth && upstream.oauth.clientSecret !== undefined) {
      collect(upstream.oauth.clientSecret);
    }
  }

  return { env: [...env].sort(), secrets: [...secrets].sort() };
}

/** Expand {env:NAME} and {secret:NAME} in one template string without exposing secret values on failure. */
export function resolveTemplate(
  template: string,
  label: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  secrets: Readonly<Record<string, string | undefined>> = {},
): { ok: true; value: string } | { ok: false; message: string } {
  let failure: string | undefined;

  const value = template.replaceAll(
    templatePattern,
    (_match: string, kind: string, name: string) => {
      if (kind === "env") {
        const variable = Object.hasOwn(environment, name) ? environment[name] : undefined;
        if (variable === undefined) {
          failure ??= `Missing environment variable ${name} for ${label}.`;

          return "";
        }

        return variable;
      }

      const secret = Object.hasOwn(secrets, name) ? secrets[name] : undefined;
      if (secret === undefined) {
        failure ??= `Missing stored secret ${name} for ${label}. Run gw auth set ${name}.`;

        return "";
      }

      return secret;
    },
  );

  if (failure !== undefined) return { ok: false, message: failure };

  return { ok: true, value };
}

/**
 * Expand {env:NAME} and {secret:NAME} from the host environment and private secret store,
 * then validate the resulting HTTP headers. Failures never include credential values.
 */
export function resolveHeaders(
  templates: Readonly<Record<string, string>> = {},
  environment: Readonly<Record<string, string | undefined>> = process.env,
  secrets: Readonly<Record<string, string | undefined>> = {},
): { ok: true; headers: Headers } | { ok: false; message: string } {
  const headers = new Headers();

  for (const [header, template] of Object.entries(templates)) {
    const resolved = resolveTemplate(
      template,
      `upstream header ${JSON.stringify(header)}`,
      environment,
      secrets,
    );

    if (!resolved.ok) return resolved;

    try {
      headers.set(header, resolved.value);
    } catch {
      return { ok: false, message: `Invalid HTTP upstream header ${JSON.stringify(header)}.` };
    }
  }

  return { ok: true, headers };
}

/**
 * Expand {env:NAME} and {secret:NAME} in local stdio server environment variables
 * so API keys never need to be written directly into config.json.
 */
export function resolveEnvironment(
  templates: Readonly<Record<string, string>> = {},
  environment: Readonly<Record<string, string | undefined>> = process.env,
  secrets: Readonly<Record<string, string | undefined>> = {},
): { ok: true; environment: Record<string, string> } | { ok: false; message: string } {
  const result: Record<string, string> = {};

  for (const [key, template] of Object.entries(templates)) {
    const resolved = resolveTemplate(
      template,
      `upstream environment variable ${JSON.stringify(key)}`,
      environment,
      secrets,
    );

    if (!resolved.ok) return resolved;

    result[key] = resolved.value;
  }

  return { ok: true, environment: result };
}

function limit(policy: { maximum: number }) {
  return z.number().int().min(1).max(policy.maximum);
}

function defaultLimit(policy: { maximum: number; default: number }) {
  return limit(policy).default(policy.default);
}

function validateRemoteOAuth(
  upstream: {
    readonly url: string;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly oauth?: false | z.infer<typeof oauthConfig> | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (!upstream.oauth) return;

  if (Object.keys(upstream.headers ?? {}).some((name) => name.toLowerCase() === "authorization")) {
    context.addIssue({
      code: "custom",
      path: ["headers"],
      message: "OAuth owns the Authorization header.",
    });
  }

  if (!URL.canParse(upstream.url)) return;

  const url = new URL(upstream.url);
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    (url.protocol !== "https:" && !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
  ) {
    context.addIssue({
      code: "custom",
      path: ["url"],
      message: "OAuth requires HTTPS or a loopback URL without credentials or a fragment.",
    });
  }
}

function withProtoKeyGuard<T extends z.ZodType>(schema: T) {
  return z.preprocess((value: z.input<T>, context: z.RefinementCtx) => {
    if (typeof value === "object" && value !== null && Object.hasOwn(value, "__proto__")) {
      context.addIssue({
        code: "custom",
        path: ["__proto__"],
        message: 'Server name "__proto__" is not supported.',
      });

      return z.NEVER;
    }

    return value;
  }, schema);
}
