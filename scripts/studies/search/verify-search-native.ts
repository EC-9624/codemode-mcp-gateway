import { deepStrictEqual, ok, rejects, strictEqual, throws } from "node:assert";
import { spawn } from "node:child_process";
import { rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { nativeTasks } from "../../fixtures/search-native/tasks.ts";
import {
  createNativeServer,
  gradeNative,
  NativeDiscovery,
  nativeInstructions,
  type NativeCatalog,
  type NativeEvent,
} from "../../support/native-discovery.ts";
import {
  discoveryDirectory,
  NativeOpenCodeTrial,
  nativeAllowedActions,
  readNativeMessages,
  verifyNativePermissions,
  hasNativeTurnGrounding,
  type NativeModelEvidence,
} from "../../support/native-opencode.ts";
import type { DiscoveryApi } from "../../support/search-discovery-opencode.ts";

export async function verifyNativeStudy(catalog: NativeCatalog): Promise<void> {
  const mixed = catalog.namespaces.includes("git");
  strictEqual(catalog.tools.length, mixed ? 155 : 15);
  deepStrictEqual(
    catalog.namespaces,
    mixed ? ["git", "github", "maps", "slack"] : ["maps", "slack"],
  );
  strictEqual(catalog.tools.filter((tool) => tool.namespace === "maps").length, 7);
  strictEqual(catalog.tools.filter((tool) => tool.namespace === "slack").length, 8);
  const task = nativeTasks.find((entry) => entry.id === "coordinate-address");
  ok(task);
  let contracts = 1;

  for (const algorithm of ["gateway-frozen", "opencode-style", "pi-style"] as const) {
    const state = new NativeDiscovery(catalog, algorithm, "text", 8);
    const audit: NativeEvent[] = [];
    const server = createNativeServer(state, catalog.namespaces, (event) => audit.push(event));
    const client = new Client({ name: "native-discovery-verifier", version: "1" });
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => server.close());
    cleanup.defer(() => client.close());
    const [toClient, toServer] = InMemoryTransport.createLinkedPair();
    await server.connect(toServer);
    await client.connect(toClient);
    const listing = await client.listTools();
    deepStrictEqual(
      listing.tools.map((tool) => tool.name),
      ["search", "inspect", "submit_selection"],
    );
    ok(
      listing.tools.every(
        (tool) => !tool.name.startsWith("maps_") && !tool.name.startsWith("slack_"),
      ),
    );
    await rejects(
      client.callTool({
        name: "maps_reverse_geocode",
        arguments: { latitude: 13.7563, longitude: 100.5018 },
      }),
      /Tool maps_reverse_geocode not found/u,
    );
    strictEqual(state.outcome().admitted, 0);
    contracts++;

    const search = await client.callTool({
      name: "search",
      arguments: { query: "maps_reverse_geocode", namespace: "maps" },
    });

    strictEqual(search.isError, undefined);

    const inspection = await client.callTool({
      name: "inspect",
      arguments: { name: "maps_reverse_geocode" },
    });

    strictEqual(inspection.isError, undefined);

    const receipt = await client.callTool({
      name: "submit_selection",
      arguments: {
        selection: {
          kind: "tool",
          name: "maps_reverse_geocode",
          args: { latitude: 13.7563, longitude: 100.5018 },
        },
      },
    });

    strictEqual(receipt.isError, undefined);
    strictEqual(gradeNative(task, state.outcome(), catalog).success, true);
    strictEqual(audit.length, 3);
    deepStrictEqual(audit[2]?.observation, {
      type: "selection_receipt",
      recorded: true,
      terminal: true,
    });
    contracts++;

    const before = state.outcome();

    const rejected = await client.callTool({
      name: "submit_selection",
      arguments: { selection: { kind: "unsupported", reason: "Change the prior answer" } },
    });

    strictEqual(rejected.isError, true);
    const after = state.outcome();
    ok(before.status === "submitted" && after.status === "submitted");
    deepStrictEqual(after.selection, {
      kind: "tool",
      name: "maps_reverse_geocode",
      args: { latitude: 13.7563, longitude: 100.5018 },
    });
    strictEqual(after.admitted, 3);
    contracts++;
  }

  const uninspected = new NativeDiscovery(catalog, "pi-style", "text", 8);
  uninspected.call("submit_selection", {
    selection: {
      kind: "tool",
      name: "maps_reverse_geocode",
      args: { latitude: 13.7563, longitude: 100.5018 },
    },
  });
  strictEqual(
    gradeNative(task, uninspected.outcome(), catalog).failure,
    "selection-without-inspection-or-search",
  );
  const args = { latitude: "13.7563", longitude: 100.5018 };
  strictEqual(catalog.validate("maps_reverse_geocode", args).valid, false);
  strictEqual(args.latitude, "13.7563");
  contracts++;

  const causalState = new NativeDiscovery(catalog, "pi-style", "text", 8);
  causalState.call("search", { query: "maps_reverse_geocode", namespace: "maps" });
  causalState.call("inspect", { name: "maps_reverse_geocode" });

  const proposed = {
    kind: "tool",
    name: "maps_reverse_geocode",
    args: { latitude: 13.7563, longitude: 100.5018 },
  } as const;

  causalState.call("submit_selection", { selection: proposed });

  const modelEvidence = {
    modelSteps: 3,
    usage: { input: 30, output: 15, reasoning: 0, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0 },
    calls: [
      {
        step: 1,
        name: "discovery_native_search",
        helper: true,
        executed: true,
        status: "completed",
        input: { query: "maps_reverse_geocode", namespace: "maps" },
      },
      {
        step: 2,
        name: "discovery_native_inspect",
        helper: true,
        executed: true,
        status: "completed",
        input: { name: "maps_reverse_geocode" },
      },
      {
        step: 3,
        name: "discovery_native_submit_selection",
        helper: true,
        executed: true,
        status: "completed",
        input: { selection: proposed },
      },
    ],
  } satisfies NativeModelEvidence;

  strictEqual(
    hasNativeTurnGrounding(causalState.outcome(), modelEvidence, catalog, "pi-style", "text"),
    true,
  );
  strictEqual(
    hasNativeTurnGrounding(
      causalState.outcome(),
      { ...modelEvidence, calls: modelEvidence.calls.map((call) => ({ ...call, step: 1 })) },
      catalog,
      "pi-style",
      "text",
    ),
    false,
    "Parallel inspect/submit does not establish that the model received schema feedback.",
  );
  contracts++;

  const wrong = new NativeDiscovery(catalog, "pi-style", "text", 8);
  wrong.call("search", { query: "maps_reverse_geocode" });
  wrong.call("inspect", { name: "maps_reverse_geocode" });
  wrong.call("submit_selection", {
    selection: {
      kind: "tool",
      name: "maps_reverse_geocode",
      args: { latitude: 0, longitude: 100.5018 },
    },
  });
  strictEqual(gradeNative(task, wrong.outcome(), catalog).failure, "task-arguments");
  contracts++;

  const blocked = new NativeDiscovery(catalog, "pi-style", "text", 2);
  strictEqual(blocked.call("inspect", { name: "maps_reverse_geocode" }).type, "error");
  strictEqual(blocked.call("search", { query: "places", namespace: "unknown" }).type, "error");
  strictEqual(
    blocked.call("submit_selection", { selection: { kind: "unsupported", reason: "Too late" } })
      .type,
    "error",
  );
  strictEqual(blocked.outcome().admitted, 2);
  strictEqual(blocked.outcome().attempts, 3);
  strictEqual(blocked.outcome().status, "exhausted");
  contracts++;

  const negative = nativeTasks.find((entry) => entry.id === "taxi-reservation");
  ok(negative);
  const early = new NativeDiscovery(catalog, "pi-style", "text", 8);
  early.call("submit_selection", {
    selection: { kind: "unsupported", reason: "Guessed without searching" },
  });
  strictEqual(gradeNative(negative, early.outcome(), catalog).correctSelection, true);
  strictEqual(gradeNative(negative, early.outcome(), catalog).failure, "pre-retrieval-abstention");
  const grounded = new NativeDiscovery(catalog, "pi-style", "text", 8);
  grounded.call("search", { query: "reserve taxi payment", namespace: "maps" });
  grounded.call("submit_selection", {
    selection: { kind: "unsupported", reason: "No booking or payment capability is advertised." },
  });
  strictEqual(gradeNative(negative, grounded.outcome(), catalog).success, true);
  strictEqual(gradeNative(task, grounded.outcome(), catalog).failure, "false-unsupported");
  contracts++;

  const unsupportedOutcome = grounded.outcome();
  ok(unsupportedOutcome.status === "submitted");

  const unsupportedEvidence = {
    ...modelEvidence,
    modelSteps: 2,
    calls: [
      {
        step: 1,
        name: "discovery_native_search",
        helper: true,
        executed: true,
        status: "completed",
        input: { query: "reserve taxi payment", namespace: "maps" },
      },
      {
        step: 2,
        name: "discovery_native_submit_selection",
        helper: true,
        executed: true,
        status: "completed",
        input: { selection: unsupportedOutcome.selection },
      },
    ],
  } satisfies NativeModelEvidence;

  strictEqual(
    hasNativeTurnGrounding(unsupportedOutcome, unsupportedEvidence, catalog, "pi-style", "text"),
    true,
  );
  strictEqual(
    hasNativeTurnGrounding(
      unsupportedOutcome,
      {
        ...unsupportedEvidence,
        calls: unsupportedEvidence.calls.map((call) => ({ ...call, step: 1 })),
      },
      catalog,
      "pi-style",
      "text",
    ),
    false,
  );
  contracts++;

  const pages = new NativeDiscovery(catalog, "pi-style", "text", 8);
  const first = pages.call("search", { query: "maps slack" });
  const second = pages.call("search", { query: "maps slack", offset: 8 });
  ok(first.type === "search_results" && second.type === "search_results");
  strictEqual(first.nextOffset, 8);
  ok(second.tools.every((tool) => !first.tools.some((entry) => entry.name === tool.name)));
  contracts++;

  for (const entry of nativeTasks) {
    if (entry.expected.kind !== "tool") continue;

    for (const alternative of entry.expected.alternatives)
      strictEqual(catalog.validate(alternative.name, alternative.args).valid, true);
  }

  const rules = [
    { action: "*", resource: "*", effect: "deny" },
    ...nativeAllowedActions.map((action) => ({ action, resource: "*", effect: "allow" })),
    { action: "browser", resource: "*", effect: "deny" },
  ];

  verifyNativePermissions(rules);
  throws(
    () => verifyNativePermissions([...rules, { action: "shell", resource: "*", effect: "allow" }]),
    /three exact helper/u,
  );
  throws(
    () =>
      verifyNativePermissions([
        ...rules,
        { action: "discovery_native_*", resource: "*", effect: "allow" },
      ]),
    /three exact helper/u,
  );
  contracts++;

  const model = { providerID: "openai", id: "fixture", variant: "low" };

  const message = {
    id: "a1",
    type: "assistant",
    model,
    cost: 0,
    tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 0 } },
    content: [
      {
        type: "text",
        text: '{"type":"submit_selection","selection":{"kind":"unsupported","reason":"not a native call"}}',
      },
      {
        type: "tool",
        name: "discovery_native_search",
        executed: true,
        state: { status: "completed", input: { query: "coordinates" } },
      },
    ],
  };

  const parsed = readNativeMessages([message], model, 10);
  strictEqual(parsed.calls.length, 1, "Text must not be interpreted as a native action.");
  strictEqual(parsed.usage.input, 10);
  throws(() => readNativeMessages([{ ...message, cost: undefined }], model, 10), /cost/u);
  throws(
    () =>
      readNativeMessages(
        [
          {
            ...message,
            content: [
              {
                type: "tool",
                name: "maps_reverse_geocode",
                executed: true,
                state: { status: "completed", input: {} },
              },
            ],
          },
        ],
        model,
        10,
      ),
    /non-helper/u,
  );
  throws(() => readNativeMessages([message], model, 0), /model steps/u);
  contracts++;

  await verifyStdio();
  contracts++;
  await verifyCli();
  contracts++;
  await verifyAdapter();
  contracts++;
  console.log(
    JSON.stringify({
      phase: "native-contracts",
      passed: contracts,
      nativeMcpRoundTrips: true,
      naturalStdioExit: true,
      modelCalls: 0,
      targetExecutions: 0,
      note: "Scripted verification; no model-discovery success claim.",
    }),
  );
}

async function verifyAdapter(): Promise<void> {
  const directory = await discoveryDirectory();
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await rm(join(directory, "opencode.json"), { force: true });
    await rmdir(directory);
  });
  const model = { providerID: "openai", id: "fixture", variant: "low" };
  const calls: string[] = [];

  const api: DiscoveryApi = async (_method, path) => {
    calls.push(path);

    if (path === "/api/info") return { version: "fixture-v2" };

    if (path === "/api/config")
      return [{ info: { mcp: { servers: { unrelated: { url: "https://invalid.example" } } } } }];

    if (path.startsWith("/api/model"))
      return { data: [{ ...model, enabled: true, capabilities: { tools: true }, cost: [] }] };

    if (path.startsWith("/api/provider/")) return { data: { integrationID: "openai" } };

    if (path.startsWith("/api/integration/"))
      return { data: { connections: [{ type: "credential", method: "oauth" }] } };

    if (path.startsWith("/api/mcp"))
      return {
        data: [
          { name: "discovery_native", status: { status: "connected" } },
          { name: "unrelated", status: { status: "disabled" } },
        ],
      };

    if (path.startsWith("/api/agent/"))
      return {
        location: { directory },
        data: {
          steps: 10,
          system: nativeInstructions,
          permissions: [
            { action: "*", resource: "*", effect: "deny" },
            ...nativeAllowedActions.map((action) => ({ action, resource: "*", effect: "allow" })),
          ],
        },
      };

    if (path === "/api/session") return { data: { id: "ses_native_fixture" } };

    if (
      path.endsWith("/prompt") ||
      path.endsWith("/wait") ||
      path.endsWith("/interrupt") ||
      path.includes("/disconnect?")
    )
      return {};

    if (path.includes("/message"))
      return path.includes("cursor=")
        ? { data: [], cursor: { next: "end-position" } }
        : {
            data: [
              {
                id: "a1",
                type: "assistant",
                model,
                cost: 0,
                tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
                content: [
                  {
                    type: "tool",
                    name: "discovery_native_search",
                    executed: true,
                    state: { status: "completed", input: { query: "location" } },
                  },
                ],
              },
            ],
            cursor: { next: "timeline-position" },
          };

    throw new Error(`Unexpected fake native API operation: ${path}`);
  };

  {
    await using trial = new NativeOpenCodeTrial(
      directory,
      model,
      { algorithm: "pi-style", track: "text", corpus: "mixed", maxCalls: 8 },
      api,
    );

    await rejects(trial.run("Should not start"), /preflight must succeed/u);
    strictEqual(calls.length, 0);
    await trial.prepare();

    const configuration = z
      .object({
        mcp: z.object({
          servers: z.record(
            z.string(),
            z.object({
              disabled: z.boolean().optional(),
              codemode: z.boolean().optional(),
              command: z.array(z.string()),
            }),
          ),
        }),
      })
      .parse(await Bun.file(join(directory, "opencode.json")).json());

    strictEqual(configuration.mcp.servers.unrelated?.disabled, true);
    strictEqual(configuration.mcp.servers.discovery_native?.codemode, false);
    ok(
      !JSON.stringify(configuration).includes("taxi-reservation"),
      "Task labels must not be loaded by the helper server.",
    );
    const result = await trial.run("A public task with no expected answer");
    strictEqual(result.calls.length, 1);
    strictEqual(
      calls.filter((path) => path.endsWith("/prompt")).length,
      1,
      "Use the native loop, not one text prompt per action.",
    );
    await rejects(trial.run("Do not reuse"), /must not reuse/u);
    await rejects(trial.prepare(), /only once/u);
  }

  strictEqual(calls.filter((path) => path.endsWith("/interrupt")).length, 1);
  strictEqual(calls.filter((path) => path.includes("/disconnect?")).length, 1);
}

async function verifyStdio(): Promise<void> {
  const directory = await discoveryDirectory();
  await using cleanup = new AsyncDisposableStack();
  const audit = join(directory, "audit.jsonl");
  cleanup.defer(async () => {
    await rm(audit, { force: true });
    await rmdir(directory);
  });

  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("../../fixtures/native-discovery-server.ts", import.meta.url)),
      JSON.stringify({ algorithm: "pi-style", track: "text", corpus: "mixed", maxCalls: 3, audit }),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    },
  );

  let forced = false;

  const timer = setTimeout(() => {
    forced = true;
    child.kill("SIGKILL");
  }, 15000);

  cleanup.defer(() => clearTimeout(timer));
  cleanup.defer(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  let stderr = "";
  child.stderr.on("data", (chunk: unknown) => {
    if (Buffer.isBuffer(chunk)) stderr += chunk.toString("utf8");
  });
  const client = new Client({ name: "native-stdio-verifier", version: "1" });
  cleanup.defer(() => client.close());
  await client.connect(new StdioServerTransport(child.stdout, child.stdin), { timeout: 5000 });
  deepStrictEqual(
    (await client.listTools()).tools.map((tool) => tool.name),
    ["search", "inspect", "submit_selection"],
  );
  await client.callTool({
    name: "search",
    arguments: { query: "maps_reverse_geocode", namespace: "maps" },
  });
  await client.callTool({ name: "inspect", arguments: { name: "maps_reverse_geocode" } });
  await client.callTool({
    name: "submit_selection",
    arguments: {
      selection: {
        kind: "tool",
        name: "maps_reverse_geocode",
        args: { latitude: 13.7563, longitude: 100.5018 },
      },
    },
  });
  child.stdin.end();
  const exit = await closed;
  strictEqual(exit.code, 0, stderr);
  strictEqual(exit.signal, null);
  strictEqual(forced, false);

  const rows = (await Bun.file(audit).text())
    .trim()
    .split("\n")
    .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));

  strictEqual(rows[0]?.phase, "started");
  strictEqual(rows.length, 4);
  strictEqual(
    z.object({ outcome: z.object({ status: z.literal("submitted") }) }).parse(rows[3]).outcome
      .status,
    "submitted",
  );
}

async function verifyCli(): Promise<void> {
  const command = [process.execPath, fileURLToPath(new URL("./search-native.ts", import.meta.url))];

  const run = async (args: string[]) => {
    const child = Bun.spawn([...command, ...args], {
      env: { ...process.env, PATH: "" },
      stdout: "pipe",
      stderr: "pipe",
    });

    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    return { out, err, code };
  };

  const plan = await run([]);
  strictEqual(plan.code, 0, plan.err);

  const data = z
    .object({
      phase: z.literal("plan"),
      modelCalls: z.literal(0),
      requiredReservedModelSteps: z.literal(180),
      trials: z.array(z.unknown()),
    })
    .parse(JSON.parse(plan.out));

  strictEqual(data.trials.length, 18);
  const missing = await run(["--approve-model-calls"]);
  ok(missing.code !== 0 && missing.err.includes("Specify --model"));

  const insufficient = await run([
    "--approve-model-calls",
    "--model",
    "openai/test",
    "--reserve-model-steps",
    "1",
  ]);

  ok(insufficient.code !== 0 && insufficient.err.includes("Reservation does not cover"));
  const unapproved = await run(["--model", "openai/test", "--reserve-model-steps", "180"]);
  ok(unapproved.code !== 0 && unapproved.err.includes("require --approve-model-calls"));
}
