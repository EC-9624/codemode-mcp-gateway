import {
  ProtocolError,
  type CallToolResult,
  type Client,
  type Tool,
} from "@modelcontextprotocol/client";
import {
  ToolResult,
  SandboxLimits,
  type ToolDefinition,
  type SandboxTool,
} from "@codemode-mcp-gateway/codemode";
import { compileToolSchema, type SchemaCompilers } from "./schema.ts";
import type { McpCatalogOptions, ToolDescription } from "./types.ts";
import { createToolSearch } from "./search.ts";

export type ToolCatalog = {
  readonly tools: Readonly<Record<string, SandboxTool>>;
  /** Exact names first, then BM25 over advertised names, descriptions, and schema text; stable ties. */
  search(query: string): ToolDescription[];
  /** Exact-name lookup without invoking a tool. */
  describe(name: string): ToolDescription | undefined;
};

export const ToolCatalog = {
  /**
   * Snapshot bindings and searchable metadata for any tool set, without server-specific rules.
   * Schema objects remain caller-owned, read-only references; search text is snapshotted once
   * and indexed lazily on the first search.
   */
  create(definitions: Readonly<Record<string, ToolDefinition>>): ToolCatalog {
    const tools: Record<string, SandboxTool> = {};
    // Null prototype keeps Object.prototype keys like toString/constructor absent unless declared.
    Object.setPrototypeOf(tools, null);
    const descriptions = new Map<string, ToolDescription>();

    for (const [name, tool] of Object.entries(definitions)) {
      tools[name] = tool.execute;

      const metadata: ToolDescription =
        tool.inputSchema === undefined
          ? { name, description: tool.description }
          : { name, description: tool.description, inputSchema: tool.inputSchema };

      descriptions.set(name, Object.freeze(metadata));
    }

    Object.freeze(tools);

    return {
      tools,
      search: createToolSearch(descriptions.values()),
      describe(name) {
        return descriptions.get(name);
      },
    };
  },
};

const MAX_TIMEOUT_MS = SandboxLimits.timeoutMs.maximum;

/**
 * Discover a catalog snapshot from a connected, application-owned MCP client.
 * Refresh the listing and compile each input schema once. Missing tools capability returns
 * an empty catalog; invalid options, duplicate names, and invalid schemas reject setup.
 * The caller owns the client on every exit, and must keep it connected for later tool calls.
 *
 * Discovery options do not carry into invocation: calls use the execution's signal.
 * MCP isError responses remain data. Protocol errors expose their code/message, not data or stacks;
 * other invocation exceptions use the sandbox's private boundary.
 */
export async function createMcpCatalog(
  client: Client,
  options: McpCatalogOptions = {},
): Promise<ToolCatalog> {
  const timeoutMs = options.timeoutMs ?? 15_000;

  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError(`timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}.`);
  }

  const signal = options.signal;
  signal?.throwIfAborted();
  const capabilities = client.getServerCapabilities();

  if (client.transport === undefined || capabilities === undefined) {
    throw new Error("Connect the MCP client before discovering tools.");
  }

  if (capabilities.tools === undefined) return ToolCatalog.create({});

  using cleanup = new DisposableStack();
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  cleanup.defer(() => signal?.removeEventListener("abort", abort));
  signal?.addEventListener("abort", abort, { once: true });
  const expiresAt = performance.now() + timeoutMs;

  const expire = () => {
    controller.abort(new Error(`MCP tool discovery exceeded the ${timeoutMs} ms limit.`));
  };

  const timer = setTimeout(expire, timeoutMs);

  cleanup.defer(() => clearTimeout(timer));

  // The SDK aggregates pages and populates its output-schema cache. Refresh bypasses stale listings,
  // and forwarding timeout/maxTotalTimeout avoids clipping deadlines beyond the SDK's 60s default.
  const listing = await client.listTools(undefined, {
    signal: controller.signal,
    cacheMode: "refresh",
    timeout: timeoutMs,
    maxTotalTimeout: timeoutMs,
  });

  controller.signal.throwIfAborted();
  const names = new Set<string>();

  for (const tool of listing.tools) {
    if (names.has(tool.name)) {
      throw new Error(`MCP tool discovery returned duplicate name ${JSON.stringify(tool.name)}.`);
    }

    names.add(tool.name);
  }

  const compilers: SchemaCompilers = {};
  const definitions: Record<string, ToolDefinition> = {};
  Object.setPrototypeOf(definitions, null);

  for (const tool of listing.tools) {
    // Synchronous compilation can outlast the timer before the event loop gets another turn.
    if (performance.now() >= expiresAt) expire();

    controller.signal.throwIfAborted();
    const compiled = createMcpTool(client, tool, options.onToolResponse, compilers);

    if (!compiled.ok) {
      if (options.onInvalidTool === undefined) {
        throw new Error(
          `Invalid input schema for tool ${JSON.stringify(tool.name)}: ${compiled.message}`,
          { cause: compiled.cause },
        );
      }

      const invalid: { name: string; message: string; cause?: unknown } = {
        name: tool.name,
        message: compiled.message,
      };

      if (compiled.cause !== undefined) invalid.cause = compiled.cause;

      options.onInvalidTool(invalid);

      continue;
    }

    definitions[tool.name] = compiled.definition;
  }

  if (performance.now() >= expiresAt) expire();

  controller.signal.throwIfAborted();

  return ToolCatalog.create(definitions);
}

type CreatedMcpTool =
  | { ok: true; definition: ToolDefinition }
  | { ok: false; message: string; cause?: unknown };

function createMcpTool(
  client: Client,
  tool: Tool,
  onResponse: McpCatalogOptions["onToolResponse"],
  compilers: SchemaCompilers,
): CreatedMcpTool {
  const compiled = compileToolSchema(tool.inputSchema, compilers);

  if (!compiled.ok) {
    const failure: CreatedMcpTool = { ok: false, message: compiled.message };

    if (compiled.cause !== undefined) failure.cause = compiled.cause;

    return failure;
  }

  return {
    ok: true,
    definition: {
      description: tool.description ?? `MCP tool: ${tool.name}`,
      inputSchema: compiled.schema,
      async execute(args, context) {
        if (args !== undefined && !isArguments(args)) {
          return ToolResult.failure("MCP tool arguments must be an object.");
        }

        context.signal.throwIfAborted();
        const normalized = args ?? {};
        const error = compiled.validate(normalized);

        if (error !== undefined) {
          return ToolResult.failure(`Invalid arguments for ${JSON.stringify(tool.name)}: ${error}`);
        }

        let response: CallToolResult;

        try {
          response = await client.callTool(
            { name: tool.name, arguments: normalized },
            { signal: context.signal },
          );
        } catch (cause) {
          // The SDK also uses ProtocolError for local output validation. Both messages are public.
          if (cause instanceof ProtocolError) {
            return ToolResult.failure(
              `MCP tool ${JSON.stringify(tool.name)} failed (code ${cause.code}): ${cause.message}`,
              { cause },
            );
          }

          throw cause;
        }

        onResponse?.(context, response.isError === true);

        const result: {
          content: CallToolResult["content"];
          structuredContent?: CallToolResult["structuredContent"];
          isError?: CallToolResult["isError"];
        } = { content: response.content };

        if (response.structuredContent !== undefined)
          result.structuredContent = response.structuredContent;

        if (response.isError !== undefined) result.isError = response.isError;

        return ToolResult.success(result);
      },
    },
  };
}

function isArguments(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
