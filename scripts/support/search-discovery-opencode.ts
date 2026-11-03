import { ok, strictEqual } from "node:assert";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  discoveryProtocol,
  type DiscoveryInput,
  type DiscoveryReply,
  type DiscoveryUsage,
} from "./search-discovery.ts";

export type DiscoveryModel = {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
};

export type DiscoveryApi = (
  method: string,
  path: string,
  body: unknown,
  cwd: string,
) => Promise<unknown>;

const sourceDirectory = fileURLToPath(new URL("../../", import.meta.url));

const tokensSchema = z.object({
  input: z.number().finite().nonnegative(),
  output: z.number().finite().nonnegative(),
  reasoning: z.number().finite().nonnegative(),
  cache: z.object({
    read: z.number().finite().nonnegative(),
    write: z.number().finite().nonnegative(),
  }),
});

const assistantSchema = z.object({
  id: z.string(),
  type: z.literal("assistant"),
  model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }),
  finish: z.string().optional(),
  error: z.unknown().optional(),
  cost: z.number().finite().nonnegative(),
  tokens: tokensSchema,
  content: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
      native: z.object({ phase: z.string().optional() }).optional(),
    }),
  ),
});

/** Parses only this request's new messages. Missing usage is an error, never zero-cost evidence. */
export function readDiscoveryReply(
  value: unknown,
  model: DiscoveryModel,
  seen: ReadonlySet<string>,
) {
  const messages = z
    .object({
      data: z.array(z.object({ id: z.string(), type: z.string() }).passthrough()),
      cursor: z.object({ next: z.string().nullable().optional() }).optional(),
    })
    .parse(value);

  ok(
    messages.cursor?.next === undefined || messages.cursor.next === null,
    "Model transcript pagination must be resolved before accounting for cost.",
  );

  const fresh = messages.data.flatMap((message) =>
    message.type === "assistant" && !seen.has(message.id) ? [assistantSchema.parse(message)] : [],
  );

  ok(fresh.length > 0, "No new assistant message was returned.");

  for (const message of fresh) {
    strictEqual(message.model.providerID, model.providerID, "Unexpected provider fallback.");
    strictEqual(message.model.id, model.id, "Unexpected model fallback.");
    strictEqual(message.model.variant, model.variant, "Unexpected model variant.");
    ok(message.error === undefined, "The model request failed; do not continue a paid comparison.");
    ok(
      message.content.every((part) => part.type !== "tool"),
      "Native tool calls are forbidden in the controlled discovery loop.",
    );
  }

  const final = fresh.filter((message) => message.finish === "stop");
  strictEqual(
    final.length,
    1,
    "Require one completed JSON-action response; do not silently replay requests.",
  );
  const message = final[0];
  ok(message);

  const textParts = message.content.filter(
    (part) => part.type === "text" && part.text !== undefined,
  );

  const phased = textParts.some((part) => part.native?.phase !== undefined);

  const answerParts = phased
    ? textParts.filter((part) => part.native?.phase === "final_answer")
    : textParts;

  ok(
    !phased || answerParts.length > 0,
    "A phased response must include final-answer text; do not guess an action from commentary.",
  );
  const text = answerParts.map((part) => part.text).join("");

  const usage: DiscoveryUsage = fresh.reduce(
    (sum, entry) => ({
      input: sum.input + entry.tokens.input,
      output: sum.output + entry.tokens.output,
      reasoning: sum.reasoning + entry.tokens.reasoning,
      cache: {
        read: sum.cache.read + entry.tokens.cache.read,
        write: sum.cache.write + entry.tokens.cache.write,
      },
      reportedCostUsd: sum.reportedCostUsd + entry.cost,
    }),
    { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 }, reportedCostUsd: 0 },
  );

  return { reply: { text, usage }, ids: fresh.map((entry) => entry.id) };
}

export type DiscoveryLimit =
  | { readonly kind: "reported-usd"; readonly amount: number }
  | { readonly kind: "subscription-decisions"; readonly count: number };

/** USD is post-request accounting; subscription decisions are counted before admission, not billed as zero. */
export class DiscoverySpend {
  private spent = 0;
  private known = true;
  private decisions = 0;

  constructor(readonly limit: DiscoveryLimit) {
    if (limit.kind === "reported-usd") ok(Number.isFinite(limit.amount) && limit.amount > 0);
    else ok(Number.isInteger(limit.count) && limit.count > 0 && limit.count <= 1000);
  }

  get reportedUsd(): number {
    return this.spent;
  }
  get canRequest(): boolean {
    if (!this.known) return false;

    return this.limit.kind === "reported-usd"
      ? this.spent < this.limit.amount
      : this.decisions < this.limit.count;
  }

  get admittedDecisions(): number {
    return this.decisions;
  }

  admit(): void {
    ok(this.canRequest, "Usage stop reached; no additional decision is admitted.");
    this.decisions++;
  }

  record(usage: DiscoveryUsage): void {
    ok(this.known, "Cost accounting is unknown after a failed request.");
    ok(Number.isFinite(usage.reportedCostUsd) && usage.reportedCostUsd >= 0);
    this.spent += usage.reportedCostUsd;
  }

  markUnknown(): void {
    this.known = false;
  }
}

/** Runs one text-only, deny-all-tools OpenCode session per trial. No MCP server is added. */
export class OpenCodeDiscovery {
  private active: string | undefined;
  private readonly seen = new Set<string>();
  private sent = 0;
  readonly sessions: string[] = [];

  constructor(
    readonly directory: string,
    readonly model: DiscoveryModel,
    readonly spend: DiscoverySpend,
    private readonly api: DiscoveryApi = discoveryApi,
  ) {}

  async prepare(): Promise<{ version: string }> {
    const info = z
      .object({ version: z.string() })
      .parse(await this.api("get", "/api/info", undefined, sourceDirectory));

    const entries = z
      .array(
        z.object({
          type: z.string(),
          info: z
            .object({
              mcp: z.object({ servers: z.record(z.string(), z.unknown()).optional() }).optional(),
            })
            .optional(),
        }),
      )
      .parse(await this.api("get", "/api/config", undefined, sourceDirectory));

    const inherited = [
      ...new Set(entries.flatMap((entry) => Object.keys(entry.info?.mcp?.servers ?? {}))),
    ];

    const permissions = [{ action: "*", resource: "*", effect: "deny" }];
    await Bun.write(
      join(this.directory, "opencode.json"),
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          snapshots: false,
          warming: false,
          compaction: { auto: false },
          agents: {
            "search-discovery": {
              mode: "primary",
              steps: 2,
              permissions,
              system: discoveryProtocol,
            },
          },
          mcp: {
            servers: Object.fromEntries(
              inherited.map((name) => [
                name,
                { type: "local", command: ["false"], disabled: true },
              ]),
            ),
          },
        },
        null,
        2,
      ),
    );
    const location = `?location[directory]=${encodeURIComponent(this.directory)}`;

    const models = z
      .object({
        data: z.array(
          z.object({
            id: z.string(),
            providerID: z.string(),
            enabled: z.boolean(),
            cost: z.array(
              z.object({
                input: z.number().finite().nonnegative(),
                output: z.number().finite().nonnegative(),
              }),
            ),
          }),
        ),
      })
      .parse(await this.api("get", `/api/model${location}`, undefined, this.directory));

    const model = models.data.find(
      (entry) => entry.id === this.model.id && entry.providerID === this.model.providerID,
    );

    ok(model?.enabled, "The requested model is not enabled; no model fallback is allowed.");

    if (this.spend.limit.kind === "reported-usd") {
      ok(
        model.cost.some((cost) => cost.input > 0 || cost.output > 0),
        "A reported-spend stop requires nonzero model price metadata; use explicit subscription decision accounting for a ChatGPT plan.",
      );
    } else {
      strictEqual(
        this.model.providerID,
        "openai",
        "Subscription mode is restricted to the OpenAI ChatGPT connection.",
      );
      ok(
        model.cost.every((cost) => cost.input === 0 && cost.output === 0),
        "Subscription mode must not bypass a priced API model.",
      );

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
            (connection) =>
              connection.type === "credential" &&
              connection.method === "oauth" &&
              connection.status === undefined,
          ),
        "Subscription mode requires an authenticated OAuth-only connection; no API-key/environment fallback is allowed.",
      );
    }

    const servers = z
      .object({ data: z.array(z.object({ status: z.object({ status: z.string() }) })) })
      .parse(await this.api("get", `/api/mcp${location}`, undefined, this.directory));

    ok(
      servers.data.every((entry) => entry.status.status === "disabled"),
      "A real MCP server remains enabled in the discovery Location.",
    );

    const agent = z
      .object({
        location: z.object({ directory: z.string() }),
        data: z.object({
          steps: z.number(),
          system: z.string(),
          permissions: z.array(
            z.object({ action: z.string(), resource: z.string(), effect: z.string() }),
          ),
        }),
      })
      .parse(
        await this.api("get", `/api/agent/search-discovery${location}`, undefined, this.directory),
      );

    strictEqual(agent.location.directory, this.directory);
    strictEqual(agent.data.steps, 2);
    strictEqual(agent.data.system, discoveryProtocol);

    const lastUniversal = agent.data.permissions.findLastIndex(
      (rule) => rule.action === "*" && rule.resource === "*",
    );

    ok(
      lastUniversal >= 0 &&
        agent.data.permissions.slice(lastUniversal).every((rule) => rule.effect === "deny"),
      "The effective agent requires a deny-all rule with no later allow/ask rules.",
    );

    return info;
  }

  async start(): Promise<void> {
    ok(this.active === undefined, "Close the previous trial before starting another.");
    ok(this.spend.canRequest, "Usage/spend stop reached; no new trial may start.");

    const created = z.object({ data: z.object({ id: z.string() }) }).parse(
      await this.api(
        "post",
        "/api/session",
        {
          title: "Controlled tool discovery",
          agent: "search-discovery",
          model: this.model,
          location: { directory: this.directory },
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
        },
        this.directory,
      ),
    );

    ok(
      !this.sessions.includes(created.data.id),
      "A trial must not reuse a previous model session.",
    );
    this.active = created.data.id;
    this.sessions.push(created.data.id);
    this.seen.clear();
    this.sent = 0;
  }

  async decide(input: DiscoveryInput): Promise<DiscoveryReply> {
    const session = this.active;
    ok(session, "Start an isolated session before requesting an action.");
    ok(this.spend.canRequest, "Usage/spend stop reached; no additional request is admitted.");
    strictEqual(
      input.history.length,
      this.sent,
      "The driver must receive each observation exactly once.",
    );
    const previous = input.history.at(-1);

    const text =
      previous === undefined
        ? JSON.stringify({
            task: input.request,
            namespaces: input.namespaces,
            protocol: discoveryProtocol,
          })
        : JSON.stringify({
            observation: previous.observation,
            instruction: "Return the next single JSON action. Submission is final.",
          });

    // Once admitted, failure can leave spend uncertain. Never continue the batch on a guessed zero.
    this.spend.admit();

    try {
      await this.api("post", `/api/session/${session}/prompt`, { text }, this.directory);
      await this.api(
        "post",
        `/api/experimental/session/${session}/wait`,
        undefined,
        this.directory,
      );

      const messages: unknown[] = [];
      const cursors = new Set<string>();
      let path = `/api/session/${session}/message?type=assistant&order=asc&limit=100`;

      // Timeline cursors can exist at the end. Only an empty page establishes that all messages were read.
      for (let page = 0; ; page++) {
        ok(page < 16, "Model transcript exceeded the bounded pagination limit.");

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

        ok(!cursors.has(cursor), "Model transcript cursor did not advance.");
        cursors.add(cursor);
        path = `/api/session/${session}/message?type=assistant&limit=100&cursor=${encodeURIComponent(cursor)}`;
      }

      const parsed = readDiscoveryReply(
        { data: messages, cursor: { next: null } },
        this.model,
        this.seen,
      );

      ok(parsed.reply.usage);
      this.spend.record(parsed.reply.usage);

      for (const id of parsed.ids) this.seen.add(id);

      this.sent++;

      return parsed.reply;
    } catch (cause) {
      this.spend.markUnknown();
      throw cause;
    }
  }

  async finish(): Promise<void> {
    const session = this.active;

    if (session === undefined) return;

    await this.api("post", `/api/session/${session}/interrupt`, undefined, this.directory);
    this.active = undefined;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.finish();
  }
}

export async function discoveryDirectory(): Promise<string> {
  const base = join(tmpdir(), "opencode");
  await mkdir(base, { recursive: true });

  return realpath(await mkdtemp(join(base, "search-discovery-")));
}

async function discoveryApi(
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

  const watchdog = setTimeout(() => {
    expired = true;
    child.kill("SIGKILL");
  }, 120000);

  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    ok(
      !expired,
      "OpenCode API request exceeded 120 seconds; the trial must be interrupted before any further provider request.",
    );
    strictEqual(code, 0, `OpenCode API failed: ${method} ${path}\n${stderr}`);

    return stdout.trim() ? JSON.parse(stdout) : undefined;
  } finally {
    clearTimeout(watchdog);

    if (child.exitCode === null) child.kill("SIGKILL");
  }
}
