import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { z } from "zod";
import { ToolCatalog } from "@codemode-mcp-gateway/mcp";
import { comparisonTasks } from "./fixtures/search-comparison/queries.ts";
import { measureSearch, summarizeSearch, verifySearchMetrics } from "./support/search-metrics.ts";
import {
  enrichedDescription,
  openCodeSearch,
  piSearch,
  schemaWords,
  type ComparisonDocument,
  type MetadataTrack,
  type Rank,
} from "./support/search-comparison-rankers.ts";
import { currentSearchSource } from "./support/search-source.ts";

const flag = process.argv[2];

ok(
  process.argv.length === 2 ||
    (process.argv.length === 3 && ["--verify", "--development", "--heldout"].includes(flag ?? "")),
  "Usage: bun run eval:search [--verify|--development] (--heldout is a legacy alias for the default full dataset)",
);

const directory = new URL("./fixtures/search-comparison/", import.meta.url);
const snapshotText = await Bun.file(new URL("catalogs.json", directory)).text();

const metadata = z
  .object({
    version: z.literal(1),
    gateway: z.object({
      sourceSha256: z.string(),
      bundleSha256: z.string(),
      artifact: z.literal("gateway-baseline.txt"),
    }),
    catalogs: z.array(
      z.object({
        id: z.enum(["git", "github"]),
        split: z.enum(["development", "heldout"]),
        repository: z.string(),
        revision: z.string(),
        files: z.array(z.object({ path: z.string(), sha256: z.string() })),
        tools: z.array(
          z.object({
            name: z.string(),
            description: z.string(),
            inputSchema: z.record(z.string(), z.unknown()),
          }),
        ),
      }),
    ),
  })
  .parse(JSON.parse(snapshotText));

const bundle = await Bun.file(new URL(metadata.gateway.artifact, directory)).text();

strictEqual(digest(bundle), metadata.gateway.bundleSha256, "Frozen gateway bundle changed.");

strictEqual(
  metadata.gateway.sourceSha256,
  "12c1c1a1e16ace00105e2e0c724dd948c95fa7287a19becce229141e4d93343e",
);

strictEqual(
  metadata.gateway.bundleSha256,
  "6867328f48f2d540142d58b53d37e79e2f7c8f738d49e19e2296c300488a6f76",
);

const descriptionSchema = z.object({ name: z.string(), description: z.string() });

const frozenModule: unknown = await import(
  `data:text/javascript;base64,${Buffer.from(bundle).toString("base64")}`
);

const gateway = z
  .object({
    createToolSearch: z.function({
      input: [z.array(descriptionSchema)],
      output: z.function({ input: [z.string()], output: z.array(descriptionSchema) }),
    }),
  })
  .parse(frozenModule);

const algorithms = ["current-bm25", "gateway-frozen", "opencode-style", "pi-style"] as const;
const tracks = ["text", "enriched"] as const;
const scopes = ["catalog-local", "mixed"] as const;

type Algorithm = (typeof algorithms)[number];

type Result = {
  task: string;
  family: string;
  catalog: string;
  formulation: "request" | "authored-search";
  query: string;
  answerable: boolean;
  candidates: number;
  top20: string[];
  metrics: ReturnType<typeof measureSearch>;
  medianMs: number;
  p95Ms: number;
};

verifySearchMetrics();

verifyRankers();

validateDataset();

const current = await currentSearchSource();

if (flag === "--verify") {
  console.log(
    JSON.stringify({
      phase: "verified",
      catalogs: metadata.catalogs.map((catalog) => ({
        id: catalog.id,
        tools: catalog.tools.length,
        split: catalog.split,
      })),
      tasks: comparisonTasks.length,
      gatewayBundleSha256: digest(bundle),
      algorithms,
      current,
      note: "Integrity and mechanical contracts only; no task query rankings inspected. Both catalogs are previously inspected regression evidence.",
    }),
  );
} else {
  const tasks = comparisonTasks.filter(
    (task) => flag !== "--development" || task.catalog === "git",
  );

  const rankerSource = await Bun.file(
    new URL("./support/search-comparison-rankers.ts", import.meta.url),
  ).text();

  const queriesSource = await Bun.file(
    new URL("./fixtures/search-comparison/queries.ts", import.meta.url),
  ).text();

  const runnerSource = await Bun.file(new URL(import.meta.url)).text();

  const runs: {
    algorithm: Algorithm;
    scope: (typeof scopes)[number];
    track: MetadataTrack;
    results: Result[];
  }[] = [];

  emit({
    phase: "environment",
    dataset: "real-mcp-pilot-v1",
    experiment: "current-bm25-regression-comparison",
    bun: Bun.version,
    catalogsSha256: digest(snapshotText),
    queriesSha256: digest(queriesSource),
    rankersSha256: digest(rankerSource),
    runnerSha256: digest(runnerSource),
    gateway: metadata.gateway,
    current,
    algorithms,
    upstream: {
      pi: "c9f4c7b9fcd0f3e6b5bbc35c7c9b6cda35580eb8",
      opencode: "0b211e7d994d370288cb59b551dbd2c61596dbec",
    },
    includesHeldout: flag !== "--development",
    catalogs: metadata.catalogs.map(({ tools, files, ...catalog }) => ({
      ...catalog,
      toolCount: tools.length,
      sourceFiles: files.length,
    })),
    notes: [
      "Real upstream tool metadata; authored tasks and search formulations, not real-user dialogs or measured agent rewrites.",
      "Current BM25 uses the public MCP production catalog API. No target tools, network, models, or private accounts are used.",
      "Catalog-local is oracle scoping; mixed searches both full catalogs. Catalogs are not inflated with clones.",
      "Absent relevance labels count as nonrelevant; author judgments need independent review.",
      "Text omits schemas. Enriched gives current BM25 its original input schemas; Pi walks nested fields, OpenCode uses top-level fields, frozen gateway gets an appended text adapter. Namespace is not an extra field in the production catalog. Not an identical-field-weight comparison.",
      "Timings are in-process diagnostics: Pi retains query-time indexing; not an isolated capacity benchmark. RSS is whole-process only.",
      "The historical heldout split has already been inspected. These are regression measurements, not fresh blind validation or broad accuracy.",
    ],
  });

  for (const scope of scopes) {
    for (const track of tracks) {
      for (const algorithm of algorithms) {
        const results: Result[] = [];
        let setupMs = 0;

        for (const catalog of metadata.catalogs) {
          const members = tasks.filter((task) => task.catalog === catalog.id);

          if (members.length === 0) continue;

          const documents = (scope === "mixed" ? metadata.catalogs : [catalog]).flatMap((entry) =>
            entry.tools.map((tool) => ({ ...tool, namespace: entry.id })),
          );

          const started = performance.now();
          const rank = createRanker(algorithm, documents, track);
          const preparedMs = performance.now() - started;
          setupMs += preparedMs;
          emit({
            phase: "setup",
            algorithm,
            scope,
            track,
            catalog: catalog.id,
            documents: documents.length,
            metadataBytes: Buffer.byteLength(JSON.stringify(documents)),
            setupMs: preparedMs,
          });

          for (const task of members) {
            for (const formulation of ["request", "authored-search"] as const) {
              const query = formulation === "request" ? task.request : task.search;
              const names = rank(query);
              strictEqual(
                new Set(names).size,
                names.length,
                `Duplicate results: ${algorithm} ${task.id}`,
              );
              const validNames = new Set(documents.map((document) => document.name));

              for (const name of names) ok(validNames.has(name), `Unknown result ${name}`);

              const durations: number[] = [];

              for (let iteration = 0; iteration < 5; iteration++) {
                const start = performance.now();
                const repeated = rank(query);
                durations.push(performance.now() - start);
                deepStrictEqual(repeated, names, `Nondeterministic ${algorithm} ${task.id}`);
              }

              durations.sort((a, b) => a - b);

              const result: Result = {
                task: task.id,
                family: task.family,
                catalog: catalog.id,
                formulation,
                query,
                answerable: Object.keys(task.relevance).length > 0,
                candidates: names.length,
                top20: names.slice(0, 20),
                metrics: measureSearch(names, task.relevance),
                medianMs: durations[2] ?? 0,
                p95Ms: durations[4] ?? 0,
              };

              results.push(result);
              emit({ phase: "query", algorithm, scope, track, ...result });
            }
          }
        }

        for (const catalog of ["all", "git", "github"]) {
          for (const formulation of ["request", "authored-search"] as const) {
            const subset = results.filter(
              (result) =>
                (catalog === "all" || result.catalog === catalog) &&
                result.formulation === formulation,
            );

            if (subset.length === 0) continue;

            emit({
              phase: "summary",
              algorithm,
              scope,
              track,
              catalog,
              formulation,
              setupMs,
              ...summarize(subset),
            });
          }
        }

        runs.push({ algorithm, scope, track, results });
      }
    }
  }

  for (const run of runs) {
    if (run.algorithm === "current-bm25") continue;

    const baseline = runs.find(
      (entry) =>
        entry.algorithm === "current-bm25" &&
        entry.scope === run.scope &&
        entry.track === run.track,
    );

    ok(baseline);

    for (const result of run.results) {
      const previous: Result | undefined = baseline.results.find(
        (entry) => entry.task === result.task && entry.formulation === result.formulation,
      );

      ok(previous);
      emit({
        phase: "paired",
        algorithm: run.algorithm,
        baseline: "current-bm25",
        scope: run.scope,
        track: run.track,
        task: result.task,
        catalog: result.catalog,
        formulation: result.formulation,
        answerable: result.answerable,
        delta: {
          directAt1: result.metrics.directAt1 - previous.metrics.directAt1,
          ndcgAt5: result.metrics.ndcgAt5 - previous.metrics.ndcgAt5,
          recallAt5: result.metrics.recallAt5 - previous.metrics.recallAt5,
          recallAt20: result.metrics.recallAt20 - previous.metrics.recallAt20,
          nonRelevantAt5: result.metrics.irrelevantAt5 - previous.metrics.irrelevantAt5,
          candidates: result.candidates - previous.candidates,
        },
      });
    }
  }

  emit({
    phase: "completed",
    taskCount: tasks.length,
    queryCount: tasks.length * 2,
    evaluations: runs.reduce((sum, run) => sum + run.results.length, 0),
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    note: "Quality differences are reported, not tuned or gated away. No target tool was invoked.",
  });
}

function createRanker(
  algorithm: Algorithm,
  documents: readonly ComparisonDocument[],
  track: MetadataTrack,
): Rank {
  if (algorithm === "current-bm25") {
    const catalog = ToolCatalog.create(
      Object.fromEntries(
        documents.map((document) => {
          const definition = {
            description: document.description,
            execute: () => {
              throw new Error("Offline search comparison must not invoke tools.");
            },
          };

          if (track === "text") return [document.name, definition] as const;

          return [document.name, { ...definition, inputSchema: document.inputSchema }] as const;
        }),
      ),
    );

    return (query) => catalog.search(query).map((tool) => tool.name);
  }

  if (algorithm === "opencode-style") return openCodeSearch(documents, track);

  if (algorithm === "pi-style") return piSearch(documents, track);

  const search = gateway.createToolSearch(
    documents.map((document) => ({
      name: document.name,
      description: track === "text" ? document.description : enrichedDescription(document),
    })),
  );

  return (query) => search(query).map((tool) => tool.name);
}

function summarize(results: readonly Result[]) {
  const supported = results.filter((result) => result.answerable);
  const unsupported = results.filter((result) => !result.answerable);

  const families = [...new Set(supported.map((result) => result.family))].map((family) =>
    summarizeSearch(
      supported.flatMap((result) => (result.family === family ? [result.metrics] : [])),
    ),
  );

  return {
    supported: supported.length,
    unsupported: unsupported.length,
    metrics: summarizeSearch(supported.map((result) => result.metrics)),
    familyMacroMetrics: summarizeSearch(families),
    unsupportedWithCandidates: unsupported.filter((result) => result.candidates > 0).length,
    averageCandidates: results.reduce((sum, result) => sum + result.candidates, 0) / results.length,
    meanQueryMedianMs: results.reduce((sum, result) => sum + result.medianMs, 0) / results.length,
  };
}

function validateDataset() {
  strictEqual(
    new Set(metadata.catalogs.map((catalog) => catalog.id)).size,
    metadata.catalogs.length,
  );
  const allNames = metadata.catalogs.flatMap((catalog) => catalog.tools.map((tool) => tool.name));
  strictEqual(
    new Set(allNames).size,
    allNames.length,
    "Mixed pilot requires noncolliding original tool names.",
  );
  strictEqual(new Set(comparisonTasks.map((task) => task.id)).size, comparisonTasks.length);

  const developmentFamilies = new Set(
    comparisonTasks.flatMap((task) => (task.catalog === "git" ? [task.family] : [])),
  );

  for (const task of comparisonTasks) {
    const catalog = metadata.catalogs.find((entry) => entry.id === task.catalog);
    ok(catalog, `Unknown catalog ${task.catalog}`);
    ok(task.request.trim() && task.search.trim() && task.rationale.trim());

    if (task.catalog === "github")
      ok(!developmentFamilies.has(task.family), `Family leaked: ${task.family}`);

    for (const [name, grade] of Object.entries(task.relevance)) {
      ok(
        catalog.tools.some((tool) => tool.name === name),
        `Unknown judgment ${task.id}: ${name}`,
      );
      ok(grade === 1 || grade === 2);
    }
  }
}

function verifyRankers() {
  const documents: ComparisonDocument[] = [
    { name: "mcp__x__window", description: "Move a window", inputSchema: {}, namespace: "x" },
    {
      name: "mcp__x__capture",
      description: "Take a screenshot of a window",
      inputSchema: { properties: { target: { description: "uniquefield", type: "string" } } },
      namespace: "desktop",
    },
    { name: "mcp__x__read", description: "Read data", inputSchema: {}, namespace: "x" },
  ];

  for (const factory of [piSearch, openCodeSearch]) {
    const rank = factory(documents, "text");
    strictEqual(rank("mcp__x__window")[0], "mcp__x__window");
    deepStrictEqual(rank("uniquefield"), []);
    deepStrictEqual(factory(documents, "enriched")("uniquefield"), ["mcp__x__capture"]);
    deepStrictEqual(factory(documents, "enriched")("desktop"), ["mcp__x__capture"]);
    deepStrictEqual(rank("zzzznonexistent"), []);
  }

  // Pi sorts term coverage before scores; OpenCode's stronger name weight can beat two description terms.
  strictEqual(piSearch(documents, "text")("screenshot window")[0], "mcp__x__capture");
  strictEqual(openCodeSearch(documents, "text")("screenshot window")[0], "mcp__x__window");

  deepStrictEqual(
    schemaWords({
      properties: { parent: { properties: { child: { description: "nested" } } } },
      anyOf: [{ description: "variant" }],
    }),
    ["parent", "child", "nested", "variant"],
  );
  deepStrictEqual(schemaWords(null), []);
  deepStrictEqual(schemaWords("not a schema"), []);
  deepStrictEqual(piSearch(documents, "text")(""), []);
  deepStrictEqual(openCodeSearch(documents, "text")(""), [
    "mcp__x__capture",
    "mcp__x__read",
    "mcp__x__window",
  ]);
  deepStrictEqual(piSearch([], "text")("window"), []);
  deepStrictEqual(openCodeSearch([], "text")("window"), []);
  deepStrictEqual(openCodeSearch(documents, "text")("tools.mcp__x__window"), ["mcp__x__window"]);
  strictEqual(piSearch(documents, "text")("window")[0], "mcp__x__window");
  deepStrictEqual(
    createRanker("gateway-frozen", documents, "text")("mcp__x__window")[0],
    "mcp__x__window",
  );
  deepStrictEqual(createRanker("current-bm25", documents, "text")("uniquefield"), []);
  deepStrictEqual(createRanker("current-bm25", documents, "enriched")("uniquefield"), [
    "mcp__x__capture",
  ]);
  strictEqual(
    createRanker("current-bm25", documents, "enriched")("mcp__x__window")[0],
    "mcp__x__window",
  );
  deepStrictEqual(createRanker("current-bm25", [], "enriched")("window"), []);
  deepStrictEqual(createRanker("current-bm25", documents, "enriched")("zzzznonexistent"), []);
}

function digest(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function emit(record: Readonly<Record<string, unknown>>): void {
  console.log(JSON.stringify(record));
}
