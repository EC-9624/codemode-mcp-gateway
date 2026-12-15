import type { ToolCatalog } from "./catalog.ts";
import type { ToolDescription } from "./types.ts";
import { ToolResult, type SandboxTool } from "@codemode-mcp-gateway/codemode";

/** Compact discovery page; use describeTool for complete descriptions and input schemas. */
export type ToolSearchPage = {
  readonly tools: readonly Pick<ToolDescription, "name" | "description">[];
  readonly total: number;
  readonly nextOffset: number | null;
};

/** Search returns five previews by default; offset/limit page all matches. The app chooses helper names. */
export function createDiscoveryTools(catalog: ToolCatalog) {
  return {
    searchTools: (args) => {
      if (!isRecord(args)) {
        return ToolResult.failure("searchTools expects a non-empty query string in { query }.");
      }

      const query = Object.hasOwn(args, "query") ? args.query : undefined;

      if (typeof query !== "string" || query.trim() === "") {
        return ToolResult.failure("searchTools expects a non-empty query string in { query }.");
      }

      const limit = Object.hasOwn(args, "limit") && args.limit !== undefined ? args.limit : 5;
      const offset = Object.hasOwn(args, "offset") && args.offset !== undefined ? args.offset : 0;

      if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) {
        return ToolResult.failure("searchTools limit must be a positive safe integer.");
      }

      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
        return ToolResult.failure("searchTools offset must be a non-negative safe integer.");
      }

      const matches = catalog.search(query);

      const tools = matches.slice(offset, offset + limit).map((tool) => ({
        name: tool.name,
        description: truncateDescription(tool.description),
      }));

      const nextOffset = offset + tools.length;

      return ToolResult.success({
        tools,
        total: matches.length,
        nextOffset: nextOffset < matches.length ? nextOffset : null,
      } satisfies ToolSearchPage);
    },
    describeTool: (args) => {
      if (!isRecord(args)) {
        return ToolResult.failure("describeTool expects a tool name string in { name }.");
      }

      const name = Object.hasOwn(args, "name") ? args.name : undefined;

      if (typeof name !== "string") {
        return ToolResult.failure("describeTool expects a tool name string in { name }.");
      }

      const description = catalog.describe(name);

      if (!description) return ToolResult.failure("Tool not found in this catalog.");

      return ToolResult.success(description);
    },
  } satisfies Record<string, SandboxTool>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateDescription(raw: string): string {
  const description = raw.replace(/\s+/gu, " ").trim();

  if (description.length <= 200) return description;

  // Avoid splitting a UTF-16 surrogate pair at the boundary, which would introduce U+FFFD.
  const lastCode = description.charCodeAt(198);
  const end = lastCode >= 0xd800 && lastCode <= 0xdbff ? 198 : 199;

  return description.slice(0, end).toWellFormed() + "…";
}
