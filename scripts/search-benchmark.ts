import { ok, strictEqual } from "node:assert";
import { cpus } from "node:os";
import { type ToolDefinition } from "@codemode-mcp-gateway/codemode";
import { createDiscoveryTools, ToolCatalog } from "@codemode-mcp-gateway/mcp";
import { searchCorpus } from "./fixtures/search-corpus.ts";
import { runSearchProcess } from "./support/search-process.ts";
import { currentSearchSource } from "./support/search-source.ts";

const warmups = 20;
const iterations = 200;
const current = await currentSearchSource();

const scenarios = [
  { toolCount: 100, extraDescriptionRepeats: 0 },
  { toolCount: 1_000, extraDescriptionRepeats: 0 },
  { toolCount: 10_000, extraDescriptionRepeats: 0 },
  { toolCount: 50_000, extraDescriptionRepeats: 0 },
  { toolCount: 1_000, extraDescriptionRepeats: 24 },
];

if (process.argv.length === 2) {
  console.log(
    JSON.stringify({
      phase: "environment",
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model,
      warmups,
      iterations,
      current,
      fixtureSha256: new Bun.CryptoHasher("sha256")
        .update(
          await Bun.file(new URL("./fixtures/search-corpus.ts", import.meta.url)).arrayBuffer(),
        )
        .digest("hex"),
      notes:
        "Real catalog/discovery with synthetic metadata; fresh child per scenario, 120-second parent watchdog. RSS checked at phase boundaries against 1 GiB, not an OS-enforced memory cap. Bursts are queued synchronous host work, not parallel searches or network load. No latency gates.",
    }),
  );

  const failures: number[] = [];

  for (let index = 0; index < scenarios.length; index += 1) {
    const result = await runSearchProcess(new URL(import.meta.url), ["--scenario", String(index)]);
    console.log(JSON.stringify({ phase: "case-exit", scenario: scenarios[index], ...result }));

    if (result.status !== "completed") failures.push(index);
  }

  strictEqual(
    failures.length,
    0,
    "Benchmark cases failed or exceeded their budgets; inspect case-exit and memory records.",
  );
} else {
  strictEqual(process.argv.length, 4, "Usage: bun run bench:search");
  strictEqual(process.argv[2], "--scenario");
  const scenarioIndex = Number(process.argv[3]);
  ok(Number.isInteger(scenarioIndex));
  const scenario = scenarios[scenarioIndex];
  ok(scenario);
  await benchmark(scenario);
}

async function benchmark(scenario: (typeof scenarios)[number]) {
  const { toolCount, extraDescriptionRepeats } = scenario;

  const extraDescription =
    " Additional documentation about paging, filters, permissions, constraints, and returned data.".repeat(
      extraDescriptionRepeats,
    );

  const definitions: Record<string, ToolDefinition> = {};

  for (let index = 0; index < toolCount; index += 1) {
    const tool = searchCorpus[index % searchCorpus.length];
    ok(tool);
    const name = `mock${Math.floor(index / searchCorpus.length)}.${tool.name}`;
    definitions[name] = {
      description: `${tool.description} Synthetic records for partition ${Math.floor(index / searchCorpus.length)}.${extraDescription}`,
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
      execute: () => {
        throw new Error("Search benchmark must not invoke tools.");
      },
    };
  }

  Bun.gc(true);
  const heapBefore = process.memoryUsage().heapUsed;
  const buildStarted = performance.now();
  const catalog = ToolCatalog.create(definitions);
  const buildMs = performance.now() - buildStarted;
  const discovery = createDiscoveryTools(catalog);
  Bun.gc(true);
  const retainedHeapBytes = process.memoryUsage().heapUsed - heapBefore;
  console.log(
    JSON.stringify({
      phase: "index",
      current,
      toolCount,
      extraDescriptionRepeats,
      buildMs,
      retainedHeapBytes,
    }),
  );
  checkMemory("index");

  const queries = [
    { name: "exact qualified name", query: "mock0.billing.listInvoices" },
    { name: "intent", query: "customer invoices" },
    { name: "plural aliases", query: "failed webhook deliveries" },
    { name: "all tools match", query: "records" },
    { name: "no matches", query: "qzxv nonexistent" },
    { name: "repeated query terms", query: "records ".repeat(128) },
    {
      name: "many distinct terms",
      query: Array.from({ length: 64 }, (_, index) => `qzxv${index}`).join(" "),
    },
  ].map(({ name, query }) => {
    const firstStarted = performance.now();
    const matches = catalog.search(query).length;
    const firstMs = performance.now() - firstStarted;

    const timing = { name, query, matches, firstMs, ...measure(() => catalog.search(query)) };
    console.log(JSON.stringify({ phase: "query", toolCount, extraDescriptionRepeats, ...timing }));
    checkMemory(`query: ${name}`);

    return timing;
  });

  strictEqual(catalog.search("mock0.billing.listInvoices")[0]?.name, "mock0.billing.listInvoices");
  strictEqual(catalog.search("records").length, toolCount);
  strictEqual(catalog.search("qzxv nonexistent").length, 0);

  const page = discovery.searchTools({ query: "records" });
  ok(page.ok);
  ok(typeof page.value === "object" && page.value !== null);
  ok("tools" in page.value && Array.isArray(page.value.tools));
  strictEqual(page.value.tools.length, 5);
  ok("total" in page.value);
  strictEqual(page.value.total, toolCount);
  ok("nextOffset" in page.value);
  strictEqual(page.value.nextOffset, 5);

  const discoveryTiming = measure(() => discovery.searchTools({ query: "records" }));
  const burst = await measureBurst(() => catalog.search("records"));

  const rebuilds = Array.from({ length: 3 }, () => {
    const elapsedMs = rebuild(definitions);
    Bun.gc(true);
    checkMemory("rebuild");

    return {
      elapsedMs,
      heapUsedBytes: process.memoryUsage().heapUsed,
      rssBytes: process.memoryUsage().rss,
    };
  });

  // Rebuilding and releasing temporary catalogs must not change the retained snapshot's results.
  strictEqual(catalog.search("records").length, toolCount);

  console.log(
    JSON.stringify({
      phase: "performance",
      toolCount,
      descriptionProfile: extraDescriptionRepeats === 0 ? "short" : "long repeated documentation",
      averageDescriptionChars:
        Object.values(definitions).reduce((sum, tool) => sum + tool.description.length, 0) /
        toolCount,
      metadataBytes: Buffer.byteLength(JSON.stringify(definitions)),
      buildMs,
      retainedHeapBytes,
      // Node's resourceUsage contract reports maxRSS in KiB; memoryUsage().rss is bytes.
      peakRssBytes: process.resourceUsage().maxRSS * 1024,
      queries,
      discoveryPage: {
        ...discoveryTiming,
        returnedTools: 5,
        total: toolCount,
        responseBytes: Buffer.byteLength(JSON.stringify(page.value)),
      },
      burst,
      rebuilds,
    }),
  );
}

function measure(run: () => unknown) {
  for (let index = 0; index < warmups; index += 1) run();

  return distribution(
    Array.from({ length: iterations }, () => {
      const started = performance.now();
      run();

      return performance.now() - started;
    }),
  );
}

function distribution(samples: number[]) {
  samples.sort((a, b) => a - b);
  const median = samples[Math.ceil(samples.length * 0.5) - 1];
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
  const p99 = samples[Math.ceil(samples.length * 0.99) - 1];
  ok(median !== undefined && p95 !== undefined && p99 !== undefined);

  return { medianMs: median, p95Ms: p95, p99Ms: p99 };
}

async function measureBurst(run: () => unknown) {
  // A timer scheduled before synchronous work exposes the event-loop stall instead of timing only the search body.
  const scheduled = performance.now();

  const timer = new Promise<number>((resolve) =>
    setTimeout(() => resolve(Math.max(0, performance.now() - scheduled - 1)), 1),
  );

  for (let index = 0; index < 16; index += 1) run();

  const timerDelayMs = await timer;

  const requests = await Promise.all(
    Array.from({ length: 32 }, () => {
      const offered = performance.now();

      return new Promise<{ queueMs: number; completionMs: number }>((resolve) => {
        setTimeout(() => {
          const started = performance.now();
          run();
          resolve({ queueMs: started - offered, completionMs: performance.now() - offered });
        }, 0);
      });
    }),
  );

  return {
    requests: requests.length,
    timerBlockedBySearches: 16,
    timerDelayMs,
    queue: distribution(requests.map((request) => request.queueMs)),
    completion: distribution(requests.map((request) => request.completionMs)),
  };
}

function rebuild(definitions: Readonly<Record<string, ToolDefinition>>) {
  const started = performance.now();
  const snapshot = ToolCatalog.create(definitions);
  const elapsedMs = performance.now() - started;
  strictEqual(snapshot.search("records").length, Object.keys(definitions).length);

  return elapsedMs;
}

function checkMemory(phase: string) {
  const memory = process.memoryUsage();
  console.log(
    JSON.stringify({
      phase: "memory",
      checkpoint: phase,
      heapUsedBytes: memory.heapUsed,
      rssBytes: memory.rss,
      peakRssBytes: process.resourceUsage().maxRSS * 1024,
    }),
  );

  ok(
    memory.rss < 1024 ** 3,
    `Search benchmark exceeded the 1 GiB RSS guard after ${phase}: ${memory.rss} bytes.`,
  );
}
