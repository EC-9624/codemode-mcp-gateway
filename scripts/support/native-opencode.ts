import { ok, strictEqual } from "node:assert";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { DiscoveryAlgorithm } from "./search-discovery.ts";
import {
  discoveryDirectory,
  type DiscoveryApi,
  type DiscoveryModel,
} from "./search-discovery-opencode.ts";
import {
  nativeInstructions,
  nativeToolNames,
  nativeInspectSchema,
  nativeSearchSchema,
  nativeSubmitSchema,
  type NativeCatalog,
  type NativeOutcome,
} from "./native-discovery.ts";
import type { MetadataTrack } from "./search-comparison-rankers.ts";

export const nativeServerName = "discovery_native";
export const nativeAllowedActions = nativeToolNames.map((name) => `${nativeServerName}_${name}`);
const sourceDirectory = fileURLToPath(new URL("../../", import.meta.url));

export type NativeTrialOptions = {
  readonly algorithm: DiscoveryAlgorithm;
  readonly track: MetadataTrack;
  readonly corpus: "fresh" | "mixed";
  readonly maxCalls: number;
};

const ruleSchema = z.object({ action: z.string(), resource: z.string(), effect: z.string() });

const usageSchema = z.object({
  input: z.number().finite().nonnegative(),
  output: z.number().finite().nonnegative(),
  reasoning: z.number().finite().nonnegative(),
  cache: z.object({
    read: z.number().finite().nonnegative(),
    write: z.number().finite().nonnegative(),
  }),
});

/** Exact helper exceptions only, after a catch-all deny. No arbitrary wildcard allow can pass preflight. */
export function verifyNativePermissions(value: unknown): void {
  const rules = z.array(ruleSchema).parse(value);
  const last = rules.findLastIndex((rule) => rule.action === "*" && rule.resource === "*");
  ok(last >= 0 && rules[last]?.effect === "deny", "Native study requires a catch-all deny.");
  ok(
    rules
      .slice(last + 1)
      .every(
        (rule) =>
          rule.effect === "deny" ||
          (rule.effect === "allow" &&
            rule.resource === "*" &&
            nativeAllowedActions.includes(rule.action)),
      ),
    "Native study permits only the three exact helper actions.",
  );

  for (const action of nativeAllowedActions) {
    const rule = rules.findLast(
      (entry) => (entry.action === "*" || entry.action === action) && entry.resource === "*",
    );

    ok(rule?.effect === "allow", `Native helper is not permitted: ${action}`);
  }
}

/** Records all assistant usage and native attempts; text/commentary is never parsed as an action. */
export function readNativeMessages(value: unknown, model: DiscoveryModel, maxSteps: number) {
  const messages = z
    .array(
      z.object({
        id: z.string(),
        type: z.literal("assistant"),
        model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }),
        cost: z.number().finite().nonnegative(),
        tokens: usageSchema,
        error: z.unknown().optional(),
        content: z.array(
          z.object({
            type: z.string(),
            name: z.string().optional(),
            executed: z.boolean().optional(),
            state: z.unknown().optional(),
          }),
        ),
      }),
    )
    .parse(value);

  ok(
    messages.length > 0 && messages.length <= maxSteps,
    "Unexpected number of model steps; reserved ceiling exceeded or usage missing.",
  );
  strictEqual(
    new Set(messages.map((message) => message.id)).size,
    messages.length,
    "Duplicate assistant usage record.",
  );
  const calls = [];

  const usage = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reportedCostUsd: 0,
  };

  for (const [index, message] of messages.entries()) {
    strictEqual(message.model.providerID, model.providerID);
    strictEqual(message.model.id, model.id);
    strictEqual(message.model.variant, model.variant);
    ok(
      message.error === undefined,
      "Model request failed; retain evidence and stop the native study.",
    );
    usage.input += message.tokens.input;
    usage.output += message.tokens.output;
    usage.reasoning += message.tokens.reasoning;
    usage.cacheRead += message.tokens.cache.read;
    usage.cacheWrite += message.tokens.cache.write;
    usage.reportedCostUsd += message.cost;

    for (const part of message.content) {
      if (part.type !== "tool") continue;

      const state = z
        .object({
          status: z.enum(["completed", "error"]),
          input: z.record(z.string(), z.unknown()),
          content: z.array(z.object({ text: z.string().optional() }).passthrough()).optional(),
        })
        .parse(part.state);

      ok(
        !(state.content ?? []).some((item) =>
          item.text?.includes("Native discovery audit write failed."),
        ),
        "Native audit infrastructure failed; do not score this as a model error.",
      );
      ok(part.name !== undefined);
      const helper = nativeAllowedActions.includes(part.name);
      ok(
        helper || (part.executed === false && state.status === "error"),
        "A non-helper native tool may have executed; abort without claiming containment.",
      );
      calls.push({
        step: index + 1,
        name: part.name,
        helper,
        executed: part.executed ?? null,
        status: state.status,
        input: state.input,
      });
    }
  }

  return { modelSteps: messages.length, usage, calls };
}

export type NativeModelEvidence = ReturnType<typeof readNativeMessages>;

/** Handler order alone cannot establish that the model received a result before submitting. */
export function hasNativeTurnGrounding(
  outcome: NativeOutcome,
  evidence: NativeModelEvidence,
  catalog: NativeCatalog,
  algorithm: DiscoveryAlgorithm,
  track: MetadataTrack,
): boolean {
  if (outcome.status !== "submitted") return false;

  const submission = evidence.calls.find((call) => {
    if (call.name !== `${nativeServerName}_submit_selection` || call.status !== "completed")
      return false;

    const args = nativeSubmitSchema.safeParse(call.input);

    return args.success && isDeepStrictEqual(args.data.selection, outcome.selection);
  });

  if (submission === undefined) return false;

  const searches = evidence.calls.flatMap((call) => {
    if (call.name !== `${nativeServerName}_search` || call.status !== "completed") return [];

    const args = nativeSearchSchema.safeParse(call.input);

    if (
      !args.success ||
      (args.data.namespace !== undefined && !catalog.namespaces.includes(args.data.namespace))
    )
      return [];

    return [{ step: call.step, args: args.data }];
  });

  const selection = outcome.selection;

  if (selection.kind === "unsupported")
    return searches.some((search) => search.step < submission.step);

  return evidence.calls.some((inspection) => {
    if (
      inspection.name !== `${nativeServerName}_inspect` ||
      inspection.status !== "completed" ||
      inspection.step >= submission.step
    )
      return false;

    const args = nativeInspectSchema.safeParse(inspection.input);

    if (!args.success || args.data.name !== selection.name) return false;

    return searches.some(
      (search) =>
        search.step < inspection.step &&
        catalog
          .rank(
            algorithm,
            track,
            search.args.namespace,
          )(search.args.query)
          .slice(search.args.offset ?? 0, (search.args.offset ?? 0) + 8)
          .includes(selection.name),
    );
  });
}

/** Controls one temporary Location/session/helper connection; OpenCode owns the child process. */
export class NativeOpenCodeTrial {
  readonly modelSteps: number;
  readonly audit: string;
  private session: string | undefined;
  private connectionPrepared = false;
  private ready = false;
  private prepared = false;

  constructor(
    readonly directory: string,
    readonly model: DiscoveryModel,
    readonly options: NativeTrialOptions,
    private readonly api: DiscoveryApi = nativeApi,
  ) {
    ok(Number.isInteger(options.maxCalls) && options.maxCalls >= 1 && options.maxCalls <= 12);
    this.modelSteps = options.maxCalls + 2;
    this.audit = join(directory, "native-audit.jsonl");
  }

  async prepare(): Promise<{ version: string }> {
    ok(!this.prepared, "Prepare each native Location only once.");
    this.prepared = true;

    const info = z
      .object({ version: z.string() })
      .parse(await this.api("get", "/api/info", undefined, sourceDirectory));

    const config = z
      .array(
        z.object({
          info: z
            .object({
              mcp: z.object({ servers: z.record(z.string(), z.unknown()).optional() }).optional(),
            })
            .optional(),
        }),
      )
      .parse(await this.api("get", "/api/config", undefined, sourceDirectory));

    const inherited = [
      ...new Set(config.flatMap((entry) => Object.keys(entry.info?.mcp?.servers ?? {}))),
    ];

    ok(
      !inherited.includes(nativeServerName),
      "Choose a distinct helper name; do not shadow a user's MCP server.",
    );

    const permissions = [
      { action: "*", resource: "*", effect: "deny" },
      ...nativeAllowedActions.map((action) => ({ action, resource: "*", effect: "allow" })),
    ];

    await Bun.write(
      join(this.directory, "opencode.json"),
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          snapshots: false,
          warming: false,
          compaction: { auto: false },
          agents: {
            "native-search-study": {
              mode: "primary",
              steps: this.modelSteps,
              permissions,
              system: nativeInstructions,
            },
          },
          mcp: {
            servers: {
              ...Object.fromEntries(
                inherited.map((name) => [
                  name,
                  { type: "local", command: ["false"], disabled: true },
                ]),
              ),
              [nativeServerName]: {
                type: "local",
                codemode: false,
                protocol: "legacy",
                cwd: sourceDirectory,
                command: [
                  process.execPath,
                  "--conditions=development",
                  fileURLToPath(new URL("../fixtures/native-discovery-server.ts", import.meta.url)),
                  JSON.stringify({ ...this.options, audit: this.audit }),
                ],
              },
            },
          },
        },
        null,
        2,
      ),
    );
    this.connectionPrepared = true;
    const location = `?location[directory]=${encodeURIComponent(this.directory)}`;

    const models = z
      .object({
        data: z.array(
          z.object({
            id: z.string(),
            providerID: z.string(),
            enabled: z.boolean(),
            capabilities: z.object({ tools: z.boolean() }),
            cost: z.array(z.object({ input: z.number(), output: z.number() })),
          }),
        ),
      })
      .parse(await this.api("get", `/api/model${location}`, undefined, this.directory));

    const chosen = models.data.find(
      (entry) => entry.id === this.model.id && entry.providerID === this.model.providerID,
    );

    ok(
      chosen?.enabled && chosen.cost.every((cost) => cost.input === 0 && cost.output === 0),
      "This native runner requires an enabled unpriced ChatGPT model, not a priced API fallback.",
    );
    ok(chosen.capabilities.tools, "The selected model does not advertise native tool calling.");
    strictEqual(this.model.providerID, "openai");

    const provider = z
      .object({ data: z.object({ integrationID: z.string() }) })
      .parse(await this.api("get", `/api/provider/openai${location}`, undefined, this.directory));

    const integration = z
      .object({
        data: z.object({
          connections: z.array(
            z.object({
              type: z.string(),
              method: z.string().optional(),
              status: z.unknown().optional(),
            }),
          ),
        }),
      })
      .parse(
        await this.api(
          "get",
          `/api/integration/${encodeURIComponent(provider.data.integrationID)}${location}`,
          undefined,
          this.directory,
        ),
      );

    ok(
      integration.data.connections.length > 0 &&
        integration.data.connections.every(
          (entry) =>
            entry.type === "credential" && entry.method === "oauth" && entry.status === undefined,
        ),
      "An authenticated OAuth-only ChatGPT connection is required.",
    );
    const deadline = performance.now() + 30000;

    while (true) {
      const servers = z
        .object({
          data: z.array(z.object({ name: z.string(), status: z.object({ status: z.string() }) })),
        })
        .parse(await this.api("get", `/api/mcp${location}`, undefined, this.directory));

      ok(
        servers.data.every(
          (server) => server.name === nativeServerName || server.status.status === "disabled",
        ),
        "A real upstream remains enabled in the native study Location.",
      );
      const state = servers.data.find((server) => server.name === nativeServerName)?.status.status;

      if (state === "connected") break;

      ok(
        (state === "pending" || state === undefined) && performance.now() < deadline,
        "Native discovery helper did not connect; do not start a model.",
      );
      await Bun.sleep(100);
    }

    const agent = z
      .object({
        location: z.object({ directory: z.string() }),
        data: z.object({ steps: z.number(), system: z.string(), permissions: z.unknown() }),
      })
      .parse(
        await this.api(
          "get",
          `/api/agent/native-search-study${location}`,
          undefined,
          this.directory,
        ),
      );

    strictEqual(agent.location.directory, this.directory);
    strictEqual(agent.data.steps, this.modelSteps);
    strictEqual(agent.data.system, nativeInstructions);
    verifyNativePermissions(agent.data.permissions);
    this.ready = true;

    return info;
  }

  async run(request: string) {
    ok(this.ready, "Native preflight must succeed before a model request.");
    ok(this.session === undefined, "A native trial must not reuse a model session.");

    const permissions = [
      { action: "*", resource: "*", effect: "deny" },
      ...nativeAllowedActions.map((action) => ({ action, resource: "*", effect: "allow" })),
    ];

    const created = z.object({ data: z.object({ id: z.string() }) }).parse(
      await this.api(
        "post",
        "/api/session",
        {
          title: "Native tool discovery trial",
          agent: "native-search-study",
          model: this.model,
          location: { directory: this.directory },
          permissions,
        },
        this.directory,
      ),
    );

    this.session = created.data.id;
    await this.api(
      "post",
      `/api/session/${this.session}/prompt`,
      { text: request },
      this.directory,
    );
    await this.api(
      "post",
      `/api/experimental/session/${this.session}/wait`,
      undefined,
      this.directory,
    );
    const messages: unknown[] = [];
    const cursors = new Set<string>();
    let path = `/api/session/${this.session}/message?type=assistant&order=asc&limit=100`;

    for (let page = 0; ; page++) {
      ok(page < 16, "Native transcript pagination exceeded its bound.");

      const response = z
        .object({
          data: z.array(z.unknown()),
          cursor: z.object({ next: z.string().nullable().optional() }).optional(),
        })
        .parse(await this.api("get", path, undefined, this.directory));

      if (response.data.length === 0) break;

      messages.push(...response.data);
      const cursor = response.cursor?.next;

      if (cursor === undefined || cursor === null) break;

      ok(!cursors.has(cursor), "Native transcript cursor repeated.");
      cursors.add(cursor);
      path = `/api/session/${this.session}/message?type=assistant&limit=100&cursor=${encodeURIComponent(cursor)}`;
    }

    return readNativeMessages(messages, this.model, this.modelSteps);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.ready = false;
    await using release = new AsyncDisposableStack();

    if (this.connectionPrepared)
      release.defer(async () => {
        await this.api(
          "post",
          `/api/experimental/mcp/${nativeServerName}/disconnect?location[directory]=${encodeURIComponent(this.directory)}`,
          undefined,
          this.directory,
        );
        this.connectionPrepared = false;
      });

    if (this.session !== undefined) {
      await this.api("post", `/api/session/${this.session}/interrupt`, undefined, this.directory);
      this.session = undefined;
    }
  }
}

export { discoveryDirectory };

async function nativeApi(
  method: string,
  path: string,
  body: unknown,
  cwd: string,
): Promise<unknown> {
  const child = Bun.spawn(
    [
      "opencode",
      "api",
      method,
      path,
      ...(body === undefined ? [] : ["--data", JSON.stringify(body)]),
    ],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );

  let expired = false;

  const timer = setTimeout(
    () => {
      expired = true;
      child.kill("SIGKILL");
    },
    path.endsWith("/wait") ? 300000 : 30000,
  );

  try {
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    ok(!expired, "Native OpenCode API request timed out; stop the batch and retain evidence.");
    strictEqual(code, 0, `OpenCode API failed: ${method} ${path}\n${err}`);

    return out.trim() ? JSON.parse(out) : undefined;
  } finally {
    clearTimeout(timer);

    if (child.exitCode === null) child.kill("SIGKILL");
  }
}
