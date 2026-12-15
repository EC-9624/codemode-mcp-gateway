import { describe, expect, expectTypeOf, test } from "bun:test";
import { z } from "zod";
import {
  CodeExecutor,
  defineTool,
  ToolResult,
  type ToolDefinition,
} from "@codemode-mcp-gateway/codemode";
import { ToolCatalog, createDiscoveryTools, type ToolSearchPage } from "@codemode-mcp-gateway/mcp";

describe("ToolCatalog BM25", () => {
  test("ranks rare metadata terms above common terms using corpus statistics", () => {
    const catalog = ToolCatalog.create({
      general: { description: "workspace record", execute: () => ToolResult.success() },
      events: { description: "webhook", execute: () => ToolResult.success() },
      alpha: { description: "workspace record", execute: () => ToolResult.success() },
      bravo: { description: "workspace record", execute: () => ToolResult.success() },
      charlie: { description: "workspace record", execute: () => ToolResult.success() },
      delta: { description: "workspace record", execute: () => ToolResult.success() },
    });

    expect(catalog.search("workspace record webhook")[0]?.name).toBe("events");
  });

  test("normalizes length and saturates term frequency instead of rewarding keyword stuffing", () => {
    const catalog = ToolCatalog.create({
      verbose: {
        description: "Rotate credentials " + "unrelated details ".repeat(40),
        execute: () => ToolResult.success(),
      },
      concise: { description: "Rotate credentials", execute: () => ToolResult.success() },
      repeated: { description: "credentials ".repeat(100), execute: () => ToolResult.success() },
    });

    expect(catalog.search("rotate credentials").map((tool) => tool.name)).toEqual([
      "concise",
      "verbose",
      "repeated",
    ]);
  });

  test("uses term frequency for equal-length descriptions and deduplicates query terms", () => {
    const catalog = ToolCatalog.create({
      first: { description: "rotate idle idle idle", execute: () => ToolResult.success() },
      second: { description: "rotate rotate idle idle", execute: () => ToolResult.success() },
    });

    expect(catalog.search("rotate").map((tool) => tool.name)).toEqual(["second", "first"]);
    expect(catalog.search("ROTATE rotate")).toEqual(catalog.search("rotate"));
  });

  test("keeps insertion order for BM25 ties", () => {
    const catalog = ToolCatalog.create({
      second: { description: "Read records", execute: () => ToolResult.success() },
      first: { description: "Read records", execute: () => ToolResult.success() },
    });

    expect(catalog.search("records").map((tool) => tool.name)).toEqual(["second", "first"]);
  });

  test("prioritizes exact names over lexical relevance without rewriting dispatch paths", () => {
    const catalog = ToolCatalog.create({
      "service.lookupArchived": { description: "lookup", execute: () => ToolResult.success() },
      "service.lookup": {
        description: "Read records " + "with details ".repeat(40),
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search(" SERVICE.lookup ")[0]?.name).toBe("service.lookup");
    expect(catalog.describe("SERVICE.lookup")).toBeUndefined();
  });

  test("splits camelCase query terms so multi-word and identifier queries rank matching tools first", () => {
    const catalog = ToolCatalog.create({
      "records.search": {
        description: "Search generic records",
        execute: () => ToolResult.success(),
      },
      "customers.lookup": {
        description: "Search records",
        inputSchema: { type: "object", properties: { customerId: { type: "string" } } },
        execute: () => ToolResult.success(),
      },
      "files.list": { description: "List files", execute: () => ToolResult.success() },
      "notes.archive": {
        description: "Inspect listinvoices archive",
        execute: () => ToolResult.success(),
      },
      "crm.listInvoices": { description: "Read billing data", execute: () => ToolResult.success() },
      "billing.delete": {
        description: "Delete billing entry",
        execute: () => ToolResult.success(),
      },
    });

    expect(catalog.search("search customerId").map((tool) => tool.name)).toEqual([
      "customers.lookup",
      "records.search",
    ]);
    expect(catalog.search("listInvoices").map((tool) => tool.name)).toEqual([
      "crm.listInvoices",
      "files.list",
      "notes.archive",
    ]);
  });

  test("ranks BM25 token matches above partial-only substring matches regardless of insertion order", () => {
    const catalog = ToolCatalog.create({
      partialFirst: {
        description: "Inspect premailsuffix records",
        execute: () => ToolResult.success(),
      },
      tokenSecond: {
        description: "Send mail notifications",
        execute: () => ToolResult.success(),
      },
      unrelated: { description: "Archive records", execute: () => ToolResult.success() },
    });

    expect(catalog.search("mail").map((tool) => tool.name)).toEqual([
      "tokenSecond",
      "partialFirst",
    ]);
  });

  test.each([
    { query: "list-invoices", name: "crm.listInvoices", description: "Read billing data" },
    { query: "http-response", name: "readHTTPResponse", description: "Inspect network data" },
    { query: "search_pages", name: "notion.search-pages", description: "Find content" },
    { query: "café", name: "places.lookup", description: "Find a cafe\u0301 nearby" },
    { query: "mail", name: "sendEmail", description: "Send a message" },
    { query: "chron", name: "inspect", description: "Check synchronization state" },
    { query: ".", name: "crm.read", description: "Read data" },
    { query: "資料", name: "資料検索", description: "ドキュメントを探す" },
    { query: "🔥", name: "🔥", description: "" },
    { query: "\u0301", name: "accent", description: "cafe\u0301" },
  ])(
    "finds $name from identifier or Unicode metadata for $query",
    ({ query, name, description }) => {
      const catalog = ToolCatalog.create({
        [name]: { description, execute: () => ToolResult.success() },
      });

      expect(catalog.search(query).map((tool) => tool.name)).toEqual([name]);
    },
  );

  test.each([
    { query: "invoices", description: "Read an invoice" },
    { query: "deliveries", description: "Inspect delivery history" },
    { query: "policies", description: "Review a policy" },
    { query: "repositories", description: "Inspect a repository" },
    { query: "messages", description: "Read a message" },
    { query: "boxes", description: "Open a box" },
  ])("matches a regular English plural $query", ({ query, description }) => {
    const catalog = ToolCatalog.create({
      inspect: { description, execute: () => ToolResult.success() },
    });

    expect(catalog.search(query).map((tool) => tool.name)).toEqual(["inspect"]);
  });

  test.each([
    { query: "news", description: "Announce a new release" },
    { query: "status", description: "Read statu data" },
    { query: "analysis", description: "Read analysi data" },
    { query: "access", description: "Read acces data" },
    { query: "series", description: "Read sery data" },
    { query: "species", description: "Read specy data" },
    { query: "physics", description: "Read physic data" },
    { query: "s3keys", description: "Read s3key data" },
  ])("does not manufacture a singular for $query", ({ query, description }) => {
    const catalog = ToolCatalog.create({
      inspect: { description, execute: () => ToolResult.success() },
    });

    expect(catalog.search(query)).toEqual([]);
  });

  test("returns no matches for empty or unrelated queries without semantic guesses", () => {
    const catalog = ToolCatalog.create({
      read: { description: "Read records", execute: () => ToolResult.success() },
    });

    expect(catalog.search(" ")).toEqual([]);
    expect(catalog.search("unmatched")).toEqual([]);
    expect(catalog.search("reshedule appoitment")).toEqual([]);
    expect(ToolCatalog.create({}).search("records")).toEqual([]);
  });

  test("indexes nested schema names, descriptions, titles and string enum values, not private fields", () => {
    let calls = 0;

    const schema = {
      type: "object",
      properties: {
        customerId: { type: "string" },
        options: {
          anyOf: [
            { properties: { sector: { title: "Industry", enum: ["aerospace", "maritime"] } } },
            { items: { description: "Telemetry" } },
          ],
        },
      },
      $defs: {
        node: { properties: { recursive: { $ref: "#/$defs/node" } }, description: "Observations" },
      },
      default: "privateDefault",
      $id: "https://privateIdentifier.example",
    };

    const definition = {
      description: "Read records",
      inputSchema: schema,
      privateDetails: "privateAdapter",
      execute: () => {
        calls++;

        return ToolResult.success();
      },
    };

    const catalog = ToolCatalog.create({ inspect: definition });

    for (const query of [
      "customerId",
      "industry",
      "aerospace",
      "telemetry",
      "observations",
      "recursive",
    ]) {
      expect(catalog.search(query).map((tool) => tool.name)).toEqual(["inspect"]);
    }

    for (const query of ["privateDefault", "privateIdentifier", "privateAdapter", "$ref"]) {
      expect(catalog.search(query)).toEqual([]);
    }

    expect(catalog.describe("inspect")).toEqual({
      name: "inspect",
      description: "Read records",
      inputSchema: schema,
    });
    expect(catalog.describe("inspect")?.inputSchema).toBe(schema);
    expect(calls).toBe(0);
  });

  test("snapshots searchable text and callbacks while tolerating shared or cyclic schema metadata", async () => {
    type RecursiveSchema = {
      description: string;
      properties: { route: { description: string } };
      items?: RecursiveSchema;
    };

    const schema: RecursiveSchema = {
      description: "Original",
      properties: { route: { description: "Destination" } },
    };

    schema.items = schema;

    const definition = {
      description: "Original",
      inputSchema: schema,
      execute: () => ToolResult.success(1),
    };

    const catalog = ToolCatalog.create({ read: definition });
    definition.description = "Changed";
    definition.execute = () => ToolResult.success(2);
    schema.description = "Changed";

    expect(catalog.search("original").map((tool) => tool.name)).toEqual(["read"]);
    expect(catalog.search("destination").map((tool) => tool.name)).toEqual(["read"]);
    expect(catalog.search("changed")).toEqual([]);
    expect(await catalog.tools.read?.(undefined, { signal: new AbortController().signal })).toEqual(
      ToolResult.success(1),
    );
  });

  test("preserves absent and boolean schemas and exact prototype-like names", () => {
    const definitions = Object.fromEntries(
      ["__proto__", "constructor", "toString", "a\u0000b", ""].map((name) => [
        name,
        { description: "Read value", execute: () => ToolResult.success(name) },
      ]),
    );

    Object.setPrototypeOf(definitions, {
      inherited: { description: "Read value", execute: () => ToolResult.success() },
    });

    const catalog = ToolCatalog.create({
      ...definitions,
      any: { description: "Any", inputSchema: true, execute: () => ToolResult.success() },
      none: { description: "None", inputSchema: false, execute: () => ToolResult.success() },
    });

    expect(Object.keys(catalog.tools)).toEqual([
      "__proto__",
      "constructor",
      "toString",
      "a\u0000b",
      "",
      "any",
      "none",
    ]);
    expect(catalog.describe("inherited")).toBeUndefined();
    expect(catalog.describe("__proto__")).toEqual({ name: "__proto__", description: "Read value" });
    expect(catalog.describe("any")?.inputSchema).toBe(true);
    expect(catalog.describe("none")?.inputSchema).toBe(false);
  });

  test("uses a null prototype for catalog.tools while preserving spread and entries", () => {
    const read = () => ToolResult.success("ok");

    const catalog = ToolCatalog.create({
      read: { description: "Read value", execute: read },
    });

    expect(Object.getPrototypeOf(catalog.tools)).toBeNull();
    expect(catalog.tools["toString"]).toBeUndefined();
    expect(catalog.tools["constructor"]).toBeUndefined();
    expect("toString" in catalog.tools).toBe(false);
    expect(Object.entries(catalog.tools)).toEqual([["read", read]]);
    expect({ ...catalog.tools }).toEqual({ read });
  });
});

describe("discovery helpers", () => {
  const inheritedQuery: Record<string, unknown> = {};
  Object.setPrototypeOf(inheritedQuery, { query: "records" });

  test.each([
    { name: "null", args: null },
    { name: "an array", args: [] },
    { name: "an inherited query", args: inheritedQuery },
    { name: "a numeric query", args: { query: 42 } },
    { name: "a blank query", args: { query: " " } },
  ])("rejects invalid query ($name)", ({ args }) => {
    expect(createDiscoveryTools(ToolCatalog.create({})).searchTools(args)).toEqual(
      ToolResult.failure("searchTools expects a non-empty query string in { query }."),
    );
  });

  test.each([
    { field: "limit", value: 0 },
    { field: "limit", value: -1 },
    { field: "limit", value: 1.5 },
    { field: "limit", value: null },
    { field: "limit", value: "5" },
    { field: "limit", value: Infinity },
    { field: "limit", value: Number.MAX_SAFE_INTEGER + 1 },
    { field: "offset", value: -1 },
    { field: "offset", value: 0.5 },
    { field: "offset", value: null },
    { field: "offset", value: "0" },
    { field: "offset", value: NaN },
    { field: "offset", value: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid paging $field=$value", ({ field, value }) => {
    const result = createDiscoveryTools(ToolCatalog.create({})).searchTools({
      query: "records",
      [field]: value,
    });

    expect(result).toEqual(
      ToolResult.failure(
        field === "limit"
          ? "searchTools limit must be a positive safe integer."
          : "searchTools offset must be a non-negative safe integer.",
      ),
    );
  });

  const inheritedName: Record<string, unknown> = {};
  Object.setPrototypeOf(inheritedName, { name: "read" });

  test.each([
    { name: "null", args: null },
    { name: "an array", args: [] },
    { name: "an inherited name", args: inheritedName },
    { name: "a numeric name", args: { name: 42 } },
  ])("rejects invalid description arguments ($name)", ({ args }) => {
    expect(createDiscoveryTools(ToolCatalog.create({})).describeTool(args)).toEqual(
      ToolResult.failure("describeTool expects a tool name string in { name }."),
    );
  });

  test("pages all matches with five previews by default and explicit completion", () => {
    const catalog = ToolCatalog.create(
      Object.fromEntries(
        ["search", "fetch", "list", "count", "export", "status", "delete"].map((name) => [
          `records.${name}`,
          { description: `${name} records`, execute: () => ToolResult.success() },
        ]),
      ),
    );

    const discovery = createDiscoveryTools(catalog);

    expect(discovery.searchTools({ query: "records" })).toEqual(
      ToolResult.success({
        tools: ["search", "fetch", "list", "count", "export"].map((name) => ({
          name: `records.${name}`,
          description: `${name} records`,
        })),
        total: 7,
        nextOffset: 5,
      }),
    );
    expect(discovery.searchTools({ query: "records", offset: 5 })).toEqual(
      ToolResult.success({
        tools: [
          { name: "records.status", description: "status records" },
          { name: "records.delete", description: "delete records" },
        ],
        total: 7,
        nextOffset: null,
      }),
    );
    expect(discovery.searchTools({ query: "records", offset: 99 })).toEqual(
      ToolResult.success({ tools: [], total: 7, nextOffset: null }),
    );
    expect(discovery.searchTools({ query: "records", offset: 1, limit: 2 })).toEqual(
      ToolResult.success({
        tools: [
          { name: "records.fetch", description: "fetch records" },
          { name: "records.list", description: "list records" },
        ],
        total: 7,
        nextOffset: 3,
      }),
    );
    expect(discovery.searchTools({ query: "records", limit: 10 })).toMatchObject({
      ok: true,
      value: { total: 7, nextOffset: null },
    });
  });

  test("keeps previews compact while descriptions and large input schemas remain complete", async () => {
    let invoked = 0;
    const description = "  Search records.\n  " + "x".repeat(200) + " ";

    const catalog = ToolCatalog.create({
      "records.search": {
        description,
        inputSchema: { type: "object", description: "x".repeat(300_000) + "schema end" },
        execute: () => {
          invoked++;

          return ToolResult.success();
        },
      },
    });

    const report = await new CodeExecutor({
      tools: createDiscoveryTools(catalog),
      maxOutputBytes: 1024,
    }).execute(`
      const page = await tools.searchTools({ query: "records" });
      const selected = await tools.describeTool({ name: page.tools[0].name });
      return { page, description: selected.description, schemaLength: selected.inputSchema.description.length,
        schemaEnd: selected.inputSchema.description.endsWith("schema end") };
    `);

    expect(report.result).toEqual({
      ok: true,
      value: {
        page: {
          tools: [
            { name: "records.search", description: "Search records. " + "x".repeat(183) + "…" },
          ],
          total: 1,
          nextOffset: null,
        },
        description,
        schemaLength: 300_010,
        schemaEnd: true,
      },
    });
    expect(invoked).toBe(0);
  });

  test("truncates previews cleanly before a UTF-16 surrogate pair at index 199 without U+FFFD", () => {
    const splitBoundary = "a".repeat(198) + "🔥" + "tail";
    const wholePair = "a".repeat(197) + "🔥" + "tail";

    const catalog = ToolCatalog.create({
      "emoji.split": { description: splitBoundary, execute: () => ToolResult.success() },
      "emoji.whole": { description: wholePair, execute: () => ToolResult.success() },
    });

    const result = createDiscoveryTools(catalog).searchTools({ query: "emoji" });

    expect(result).toEqual(
      ToolResult.success({
        tools: [
          { name: "emoji.split", description: "a".repeat(198) + "…" },
          { name: "emoji.whole", description: "a".repeat(197) + "🔥…" },
        ],
        total: 2,
        nextOffset: null,
      }),
    );

    if (!result.ok) throw new Error("Expected searchTools success");

    for (const tool of result.value.tools) {
      expect(tool.description).not.toContain("\uFFFD");
      expect(tool.description.isWellFormed()).toBe(true);
    }
  });

  test("discovery describes input while the handler receives asynchronously transformed output", async () => {
    const catalog = ToolCatalog.create({
      read: defineTool({
        description: "Parse a count",
        inputSchema: z.string().transform(async (value) => Number(value)),
        execute: (count) => {
          expectTypeOf(count).toEqualTypeOf<number>();

          return ToolResult.success(count + 1);
        },
      }),
    });

    const report = await new CodeExecutor({
      tools: { ...catalog.tools, ...createDiscoveryTools(catalog) },
    }).execute(`
      const description = await tools.describeTool({ name: "read" });
      return { type: description.inputSchema.type, value: await tools.read("2") };
    `);

    expect(report.result).toEqual({ ok: true, value: { type: "string", value: 3 } });
  });

  test("counts discovery calls in the same budget as other tools", async () => {
    let calls = 0;

    const catalog = ToolCatalog.create({
      read: { description: "Read data", execute: () => ToolResult.success(++calls) },
    });

    const report = await new CodeExecutor({
      tools: { ...catalog.tools, ...createDiscoveryTools(catalog) },
      maxToolCalls: 1,
    }).execute('await tools.searchTools({ query: "read" }); return await tools.read();');

    expect(report.result).toMatchObject({
      ok: false,
      error: { kind: "limit", resource: "tool-calls" },
    });
    expect(report.calls).toHaveLength(1);
    expect(report.calls[0]?.name).toBe("searchTools");
    expect(calls).toBe(0);
  });

  test("allows caller-chosen helper names without replacing a target and reports unknown names", async () => {
    const definition: ToolDefinition = {
      description: "Application tool",
      execute: () => ToolResult.success(42),
    };

    const catalog = ToolCatalog.create({ searchTools: definition });
    const discovery = createDiscoveryTools(catalog);
    const result = discovery.searchTools({ query: "unmatched" });

    const report = await new CodeExecutor({
      tools: { ...catalog.tools, findTools: discovery.searchTools },
    }).execute(`return {
      value: await tools.searchTools(), names: (await tools.findTools({ query: "application" })).tools.map(tool => tool.name),
    };`);

    expect(report.result).toEqual({ ok: true, value: { value: 42, names: ["searchTools"] } });
    expect(discovery.describeTool({ name: "missing" })).toEqual(
      ToolResult.failure("Tool not found in this catalog."),
    );
    expectTypeOf<Extract<typeof result, { ok: true }>["value"]>().toMatchTypeOf<ToolSearchPage>();
    expect(result).toEqual(ToolResult.success({ tools: [], total: 0, nextOffset: null }));
  });
});
