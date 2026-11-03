import { deepStrictEqual, ok, rejects, strictEqual, throws } from "node:assert";
import { rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { discoveryTasks } from "../../fixtures/search-discovery-tasks.ts";
import {
  DiscoveryTrial,
  discoveryAlgorithms,
  discoveryProtocol,
  gradeDiscovery,
  type DiscoveryAction,
  type DiscoveryCatalog,
  type DiscoveryDriver,
  type DiscoveryEvent,
  type DiscoveryInput,
} from "../../support/search-discovery.ts";
import {
  discoveryDirectory,
  DiscoverySpend,
  OpenCodeDiscovery,
  readDiscoveryReply,
  type DiscoveryApi,
} from "../../support/search-discovery-opencode.ts";

export async function verifySearchDiscovery(catalog: DiscoveryCatalog): Promise<void> {
  let contracts = 0;
  const task = discoveryTasks.find((entry) => entry.id === "edit-existing-gist");
  ok(task);

  const selection = {
    kind: "tool",
    name: "update_gist",
    args: { gist_id: "aabbcc1122", filename: "notes.txt", content: "Release ready.\n" },
  } as const;

  for (const algorithm of discoveryAlgorithms) {
    const events: DiscoveryEvent[] = [];

    const outcome = await new DiscoveryTrial(catalog, algorithm, "text").run(
      task.request,
      script([
        { type: "search", query: "update_gist", namespace: "github" },
        { type: "inspect", name: "update_gist" },
        { type: "submit_selection", selection },
      ]),
      8,
      (event) => events.push(event),
    );

    strictEqual(gradeDiscovery(task, outcome, catalog).success, true);
    strictEqual(outcome.searches, 1);
    strictEqual(outcome.inspections, 1);
    strictEqual(outcome.steps, 3);
    strictEqual(events.length, 3);
    ok(
      events.every((event) => event.usage === null),
      "Scripted actions are not provider usage.",
    );
    contracts++;

    const guessed = await new DiscoveryTrial(catalog, algorithm, "text").run(
      task.request,
      script([{ type: "submit_selection", selection }]),
      8,
      () => {},
    );

    strictEqual(gradeDiscovery(task, guessed, catalog).success, false);
    strictEqual(gradeDiscovery(task, guessed, catalog).inspectedSelection, false);
    contracts++;

    const wrongArgs = await new DiscoveryTrial(catalog, algorithm, "text").run(
      task.request,
      script([
        { type: "search", query: "update_gist", namespace: "github" },
        { type: "inspect", name: "update_gist" },
        {
          type: "submit_selection",
          selection: {
            kind: "tool",
            name: "update_gist",
            args: { gist_id: "wrong-id", filename: "notes.txt", content: "Release ready.\n" },
          },
        },
      ]),
      8,
      () => {},
    );

    const wrongGrade = gradeDiscovery(task, wrongArgs, catalog);
    strictEqual(wrongGrade.schemaValid, true);
    strictEqual(wrongGrade.argumentsMatchTask, false);
    strictEqual(wrongGrade.success, false);
    contracts++;

    const invalidArgs = await new DiscoveryTrial(catalog, algorithm, "text").run(
      task.request,
      script([
        { type: "search", query: "update_gist", namespace: "github" },
        { type: "inspect", name: "update_gist" },
        {
          type: "submit_selection",
          selection: { kind: "tool", name: "update_gist", args: { gist_id: 42 } },
        },
      ]),
      8,
      () => {},
    );

    const invalidGrade = gradeDiscovery(task, invalidArgs, catalog);
    strictEqual(invalidGrade.schemaValid, false);
    ok(invalidGrade.schemaErrors.length > 0);
    contracts++;

    const blocked: DiscoveryEvent[] = [];

    const exhausted = await new DiscoveryTrial(catalog, algorithm, "text").run(
      task.request,
      async () => ({ text: '{"type":"execute","name":"update_gist","args":{}}', usage: null }),
      2,
      (event) => blocked.push(event),
    );

    strictEqual(exhausted.status, "exhausted");
    strictEqual(exhausted.steps, 2);
    strictEqual(exhausted.invalidActions, 2);
    ok(blocked.every((event) => event.observation?.type === "error"));
    contracts++;

    const repair: DiscoveryEvent[] = [];

    const repaired = await new DiscoveryTrial(catalog, algorithm, "text").run(
      task.request,
      script([
        "not JSON",
        { type: "search", query: "zzzznonexistentcapability" },
        { type: "search", query: "update_gist", namespace: "github" },
        { type: "inspect", name: "update_gist" },
        { type: "submit_selection", selection },
      ]),
      8,
      (event) => repair.push(event),
    );

    strictEqual(repaired.invalidActions, 1);
    strictEqual(repaired.searches, 2);
    strictEqual(repair[1]?.observation?.type, "search_results");

    if (repair[1]?.observation?.type === "search_results")
      strictEqual(repair[1].observation.total, 0);

    strictEqual(gradeDiscovery(task, repaired, catalog).success, true);
    contracts++;
  }

  const unsupported = discoveryTasks.find((entry) => entry.expected.kind === "unsupported");
  ok(unsupported);

  const noCapability = await new DiscoveryTrial(catalog, "pi-style", "text").run(
    unsupported.request,
    script([
      { type: "search", query: "gist ownership transfer" },
      {
        type: "submit_selection",
        selection: {
          kind: "unsupported",
          reason: "No advertised ownership-transfer capability preserves the same gist.",
        },
      },
    ]),
    8,
    () => {},
  );

  strictEqual(gradeDiscovery(unsupported, noCapability, catalog).success, true);
  strictEqual(gradeDiscovery(task, noCapability, catalog).success, false);
  contracts++;

  const premature = await new DiscoveryTrial(catalog, "pi-style", "text").run(
    unsupported.request,
    script([{ type: "submit_selection", selection: { kind: "unsupported", reason: "Guess" } }]),
    8,
    () => {},
  );

  strictEqual(gradeDiscovery(unsupported, premature, catalog).success, false);
  contracts++;

  const stopped = await new DiscoveryTrial(catalog, "pi-style", "text").run(
    task.request,
    async () => ({ stop: "spend" }),
    8,
    () => {},
  );

  strictEqual(stopped.status, "exhausted");

  if (stopped.status === "exhausted") strictEqual(stopped.reason, "spend");

  strictEqual(stopped.steps, 0);
  contracts++;

  let decisions = 0;

  const context = await new DiscoveryTrial(catalog, "pi-style", "text").run(
    "x".repeat(131073),
    async () => {
      decisions++;

      return { text: "{}", usage: null };
    },
    8,
    () => {},
  );

  strictEqual(context.status, "exhausted");
  strictEqual(decisions, 0);
  contracts++;

  const hidden: DiscoveryEvent[] = [];
  await new DiscoveryTrial(catalog, "pi-style", "text").run(
    task.request,
    script([{ type: "inspect", name: "update_gist" }]),
    1,
    (event) => hidden.push(event),
  );
  strictEqual(hidden[0]?.observation?.type, "error");
  contracts++;

  const pages: DiscoveryEvent[] = [];
  await new DiscoveryTrial(catalog, "pi-style", "text").run(
    task.request,
    script([
      { type: "search", query: "GitHub repository", namespace: "github" },
      { type: "search", query: "GitHub repository", namespace: "github", offset: 8 },
    ]),
    2,
    (event) => pages.push(event),
  );
  const first = pages[0]?.observation;
  const second = pages[1]?.observation;
  ok(first?.type === "search_results" && second?.type === "search_results");
  strictEqual(first.tools.length, 8);
  strictEqual(first.nextOffset, 8);
  ok(
    second.tools.every(
      (tool) =>
        tool.namespace === "github" && !first.tools.some((entry) => entry.name === tool.name),
    ),
  );
  contracts++;

  const reused = new DiscoveryTrial(catalog, "pi-style", "text");
  await reused.run(task.request, script([{ type: "submit_selection", selection }]), 1, () => {});
  await rejects(
    reused.run(task.request, script([{ type: "submit_selection", selection }]), 1, () => {}),
    /independent run/u,
  );
  contracts++;

  for (const entry of discoveryTasks) {
    if (entry.expected.kind !== "tool") continue;

    for (const alternative of entry.expected.alternatives)
      strictEqual(catalog.validate(alternative.name, alternative.args).valid, true);
  }

  const args = { gist_id: 123, filename: "notes.txt", content: "text" };
  strictEqual(catalog.validate("update_gist", args).valid, false);
  strictEqual(args.gist_id, 123, "Validation must not coerce model arguments.");
  strictEqual(catalog.validate("not-a-target", {}).valid, false);
  contracts++;

  const organizationTask = discoveryTasks.find(
    (entry) => entry.id === "organization-discussion-categories",
  );

  ok(organizationTask);

  const repositoryScope = await new DiscoveryTrial(catalog, "pi-style", "text").run(
    organizationTask.request,
    script([
      { type: "search", query: "list_discussion_categories" },
      { type: "inspect", name: "list_discussion_categories" },
      {
        type: "submit_selection",
        selection: {
          kind: "tool",
          name: "list_discussion_categories",
          args: { owner: "northstar-labs", repo: "orbit" },
        },
      },
    ]),
    8,
    () => {},
  );

  const scopeGrade = gradeDiscovery(organizationTask, repositoryScope, catalog);
  strictEqual(scopeGrade.schemaValid, true);
  strictEqual(
    scopeGrade.argumentsMatchTask,
    false,
    "An optional schema property can still contradict the requested scope.",
  );
  contracts++;

  contracts += await verifyAdapter();
  contracts += await verifyCli();
  console.log(
    JSON.stringify({
      phase: "contracts",
      passed: contracts,
      modelCalls: 0,
      targetToolExecutions: 0,
      note: "Hand-scripted verification, not an agent accuracy score.",
    }),
  );
}

async function verifyCli(): Promise<number> {
  const run = async (args: string[]) => {
    const child = Bun.spawn(
      [process.execPath, fileURLToPath(new URL("./search-discovery.ts", import.meta.url)), ...args],
      { env: { ...process.env, PATH: "" }, stdout: "pipe", stderr: "pipe" },
    );

    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);

    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);

      return { stdout, stderr, code };
    } finally {
      clearTimeout(timer);

      if (child.exitCode === null) child.kill("SIGKILL");
    }
  };

  const plan = await run([]);
  strictEqual(plan.code, 0, plan.stderr);

  const output = z
    .object({
      phase: z.literal("plan"),
      modelCalls: z.literal(0),
      trials: z.array(z.object({ algorithm: z.string(), task: z.string(), repeat: z.number() })),
      maxDecisionRequests: z.literal(144),
    })
    .parse(JSON.parse(plan.stdout));

  strictEqual(output.trials.length, 18);
  deepStrictEqual(
    output.trials.slice(0, 3).map((entry) => entry.algorithm),
    ["gateway-frozen", "opencode-style", "pi-style"],
  );
  deepStrictEqual(
    output.trials.slice(3, 6).map((entry) => entry.algorithm),
    ["opencode-style", "pi-style", "gateway-frozen"],
  );

  const unapproved = await run(["--model", "test/model", "--stop-after-usd", "1"]);
  ok(unapproved.code !== 0 && unapproved.stderr.includes("require --approve-model-calls"));
  const missing = await run(["--approve-model-calls"]);
  ok(missing.code !== 0 && missing.stderr.includes("Specify --model"));

  const zero = await run([
    "--approve-model-calls",
    "--model",
    "test/model",
    "--stop-after-usd",
    "0",
  ]);

  ok(zero.code !== 0 && zero.stderr.includes("expected number to be >0"));
  const mixed = await run(["--verify", "--approve-model-calls"]);
  ok(mixed.code !== 0 && mixed.stderr.includes("Verification cannot approve provider calls"));

  return 5;
}

function script(actions: readonly (DiscoveryAction | string)[]): DiscoveryDriver {
  let position = 0;

  return async (input) => {
    strictEqual(
      Object.hasOwn(input, "expected"),
      false,
      "Golden answers must not reach the decision driver.",
    );
    const action = actions[position++];
    ok(action !== undefined, "Script exhausted; do not invent another action.");

    return { text: typeof action === "string" ? action : JSON.stringify(action), usage: null };
  };
}

async function verifyAdapter(): Promise<number> {
  const model = { providerID: "test-provider", id: "test-model" };
  const tokens = { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } };

  const message = {
    id: "a1",
    type: "assistant",
    model,
    finish: "stop",
    cost: 0.02,
    tokens,
    content: [{ type: "text", text: '{"type":"search","query":"gists"}' }],
  };

  const parsed = readDiscoveryReply({ data: [message], cursor: { next: null } }, model, new Set());
  strictEqual(parsed.reply.usage?.reportedCostUsd, 0.02);
  deepStrictEqual(parsed.ids, ["a1"]);

  const phased = readDiscoveryReply(
    {
      data: [
        {
          ...message,
          content: [
            {
              type: "text",
              text: '{"type":"search","query":"tentative"}',
              native: { phase: "commentary" },
            },
            {
              type: "text",
              text: '{"type":"search","query":"final"}',
              native: { phase: "final_answer" },
            },
          ],
        },
      ],
    },
    model,
    new Set(),
  );

  strictEqual(phased.reply.text, '{"type":"search","query":"final"}');
  strictEqual(
    phased.reply.usage.reportedCostUsd,
    0.02,
    "Selecting final-answer text must not discard usage from the complete response.",
  );
  throws(
    () =>
      readDiscoveryReply(
        {
          data: [
            {
              ...message,
              content: [
                {
                  type: "text",
                  text: '{"type":"search","query":"tentative"}',
                  native: { phase: "commentary" },
                },
              ],
            },
          ],
        },
        model,
        new Set(),
      ),
    /final-answer text/u,
  );
  throws(
    () => readDiscoveryReply({ data: [{ ...message, cost: undefined }] }, model, new Set()),
    /cost/u,
  );
  throws(
    () => readDiscoveryReply({ data: [message] }, model, new Set(["a1"])),
    /No new assistant/u,
  );
  throws(
    () =>
      readDiscoveryReply(
        { data: [{ ...message, model: { providerID: "other", id: "test-model" } }] },
        model,
        new Set(),
      ),
    /provider fallback/u,
  );
  throws(
    () =>
      readDiscoveryReply(
        { data: [{ ...message, content: [{ type: "tool", name: "shell" }] }] },
        model,
        new Set(),
      ),
    /Native tool/u,
  );
  throws(
    () => readDiscoveryReply({ data: [message], cursor: { next: "more" } }, model, new Set()),
    /pagination/u,
  );

  const spend = new DiscoverySpend({ kind: "reported-usd", amount: 0.03 });
  ok(parsed.reply.usage);
  spend.record(parsed.reply.usage);
  strictEqual(spend.canRequest, true);
  spend.record(parsed.reply.usage);
  strictEqual(spend.canRequest, false);
  strictEqual(
    spend.reportedUsd,
    0.04,
    "Reported stop can overshoot; never claim a hard billing cap.",
  );

  const directory = await discoveryDirectory();
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await rm(join(directory, "opencode.json"), { force: true });
    await rmdir(directory);
  });
  const calls: { method: string; path: string; body: unknown }[] = [];
  let failPrompt = false;
  let sessionCount = 0;
  const failure = new Error("Deliberate adapter dependency failure");

  const api: DiscoveryApi = async (method, path, body) => {
    calls.push({ method, path, body });

    if (path === "/api/info") return { version: "fixture-v2" };

    if (path === "/api/config")
      return [
        {
          type: "document",
          info: { mcp: { servers: { real: { url: "https://invalid.example/mcp" } } } },
        },
      ];

    if (path.startsWith("/api/model"))
      return { data: [{ ...model, enabled: true, cost: [{ input: 1, output: 1 }] }] };

    if (path.startsWith("/api/mcp")) return { data: [{ status: { status: "disabled" } }] };

    if (path.startsWith("/api/agent"))
      return {
        location: { directory },
        data: {
          steps: 2,
          system: discoveryProtocol,
          permissions: [
            { action: "*", resource: "*", effect: "deny" },
            { action: "browser", resource: "*", effect: "deny" },
          ],
        },
      };

    if (path === "/api/session") {
      sessionCount++;

      return { data: { id: `ses_discovery_verification_${sessionCount}` } };
    }

    if (path.endsWith("/prompt")) {
      if (failPrompt) throw failure;

      return {};
    }

    if (path.includes("/message"))
      return path.includes("cursor=")
        ? { data: [], cursor: { next: "unused-end-position" } }
        : { data: [message], cursor: { next: "timeline-position" } };

    if (path.endsWith("/wait") || path.endsWith("/interrupt")) return {};

    throw new Error(`Unexpected fake API operation: ${path}`);
  };

  const ledger = new DiscoverySpend({ kind: "reported-usd", amount: 1 });
  await using adapter = new OpenCodeDiscovery(directory, model, ledger, api);
  await adapter.prepare();

  const configuration = z
    .object({
      mcp: z.object({ servers: z.record(z.string(), z.object({ disabled: z.literal(true) })) }),
      agents: z.record(
        z.string(),
        z.object({
          steps: z.literal(2),
          permissions: z.array(z.object({ effect: z.literal("deny") })),
        }),
      ),
    })
    .parse(await Bun.file(join(directory, "opencode.json")).json());

  deepStrictEqual(Object.keys(configuration.mcp.servers), ["real"]);
  await adapter.start();

  const input: DiscoveryInput = {
    request: "A public test task",
    namespaces: ["github", "git"],
    history: [],
  };

  await adapter.decide(input);
  strictEqual(ledger.reportedUsd, 0.02);
  const prompt = calls.find((call) => call.path.endsWith("/prompt"));
  ok(prompt);
  const text = z.object({ text: z.string() }).parse(prompt.body).text;
  deepStrictEqual(Object.keys(z.record(z.string(), z.unknown()).parse(JSON.parse(text))).sort(), [
    "namespaces",
    "protocol",
    "task",
  ]);
  await adapter.finish();
  strictEqual(calls.filter((call) => call.path.endsWith("/interrupt")).length, 1);

  failPrompt = true;
  await adapter.start();
  await rejects(adapter.decide(input), (cause) => cause === failure);
  strictEqual(ledger.canRequest, false, "Unknown cost must stop further admissions.");
  const before = calls.length;
  await rejects(adapter.decide(input), /spend stop/u);
  strictEqual(calls.length, before, "Do not retry a failed provider operation.");
  await adapter.finish();

  const sessionsBefore = calls.filter((call) => call.path === "/api/session").length;

  const connectedApi: DiscoveryApi = async (method, path, body, cwd) =>
    path.startsWith("/api/mcp")
      ? { data: [{ status: { status: "connected" } }] }
      : api(method, path, body, cwd);

  await using connected = new OpenCodeDiscovery(
    directory,
    model,
    new DiscoverySpend({ kind: "reported-usd", amount: 1 }),
    connectedApi,
  );

  await rejects(connected.prepare(), /real MCP server remains enabled/u);

  const allowedApi: DiscoveryApi = async (method, path, body, cwd) =>
    path.startsWith("/api/agent")
      ? {
          location: { directory },
          data: {
            steps: 2,
            system: discoveryProtocol,
            permissions: [
              { action: "*", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "allow" },
            ],
          },
        }
      : api(method, path, body, cwd);

  await using allowed = new OpenCodeDiscovery(
    directory,
    model,
    new DiscoverySpend({ kind: "reported-usd", amount: 1 }),
    allowedApi,
  );

  await rejects(allowed.prepare(), /deny-all rule/u);
  strictEqual(
    calls.filter((call) => call.path === "/api/session").length,
    sessionsBefore,
    "Unsafe preflight must not start a model session.",
  );

  const decisions = new DiscoverySpend({ kind: "subscription-decisions", count: 2 });
  decisions.admit();
  strictEqual(decisions.canRequest, true);
  decisions.admit();
  strictEqual(decisions.canRequest, false);
  strictEqual(decisions.admittedDecisions, 2);
  throws(() => decisions.admit(), /no additional decision/u);

  const subscriptionModel = { providerID: "openai", id: "subscription-test" };

  const subscriptionApi: DiscoveryApi = async (method, path, body, cwd) => {
    if (path.startsWith("/api/model"))
      return { data: [{ ...subscriptionModel, enabled: true, cost: [] }] };

    if (path.startsWith("/api/provider/openai")) return { data: { integrationID: "openai" } };

    if (path.startsWith("/api/integration/openai"))
      return { data: { connections: [{ type: "credential", method: "oauth" }] } };

    return api(method, path, body, cwd);
  };

  await using subscription = new OpenCodeDiscovery(
    directory,
    subscriptionModel,
    new DiscoverySpend({ kind: "subscription-decisions", count: 2 }),
    subscriptionApi,
  );

  await subscription.prepare();

  const keyApi: DiscoveryApi = async (method, path, body, cwd) =>
    path.startsWith("/api/integration/openai")
      ? { data: { connections: [{ type: "credential", method: "key" }] } }
      : subscriptionApi(method, path, body, cwd);

  await using key = new OpenCodeDiscovery(
    directory,
    subscriptionModel,
    new DiscoverySpend({ kind: "subscription-decisions", count: 2 }),
    keyApi,
  );

  await rejects(key.prepare(), /OAuth-only/u);

  const unpricedUsd = new OpenCodeDiscovery(
    directory,
    subscriptionModel,
    new DiscoverySpend({ kind: "reported-usd", amount: 1 }),
    subscriptionApi,
  );

  await rejects(unpricedUsd.prepare(), /nonzero model price/u);

  return 19;
}
