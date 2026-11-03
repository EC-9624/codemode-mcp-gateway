import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { cpus } from "node:os";
import { ToolCatalog } from "@codemode-mcp-gateway/mcp";
import {
  createStressTools,
  referenceRankerSha256,
  searchScenarios,
  type SearchScenario,
  type SearchStressTool,
} from "../../fixtures/search-scenarios.ts";
import {
  measureSearch,
  summarizeSearch,
  verifySearchMetrics,
} from "../../support/search-metrics.ts";
import { runSearchProcess } from "../../support/search-process.ts";
import { freshSearchScenarios } from "../../fixtures/search-fresh.ts";
import { communicationSearchScenarios } from "../../fixtures/search-communication.ts";

verifySearchMetrics();

const companion = [
  {
    flag: "--fresh",
    name: "synthetic-fresh-v1",
    fixture: "search-fresh.ts",
    scenarios: freshSearchScenarios,
    families: 12,
    answerableFamilies: 8,
    queriesPerFamily: 4,
  },
  {
    flag: "--communication",
    name: "synthetic-communication-v1",
    fixture: "search-communication.ts",
    scenarios: communicationSearchScenarios,
    families: 6,
    answerableFamilies: 4,
    queriesPerFamily: 3,
  },
].find((dataset) => process.argv.includes(dataset.flag));

const scenarios: readonly SearchScenario[] = companion?.scenarios ?? searchScenarios;

validateScenarios(scenarios);

const coreCount = scenarios.reduce((sum, scenario) => sum + scenario.tools.length, 0);
const developmentOnly = process.argv.length === 3 && process.argv[2] === "--development";

if (
  process.argv.length === 2 ||
  developmentOnly ||
  (process.argv.length === 3 && companion !== undefined)
) {
  const ranker = new Bun.CryptoHasher("sha256");

  for (const name of ["catalog.ts", "search.ts", "bm25.ts", "types.ts"]) {
    ranker.update(
      await Bun.file(new URL(`../../../packages/mcp/src/${name}`, import.meta.url)).arrayBuffer(),
    );
  }

  console.log(
    JSON.stringify({
      phase: "environment",
      dataset: companion?.name ?? "synthetic-stress-v1",
      rankerFiles: ["catalog.ts", "search.ts", "bm25.ts", "types.ts"],
      rankerSha256: ranker.digest("hex"),
      referenceRankerSha256,
      fixtureSha256: new Bun.CryptoHasher("sha256")
        .update(
          await Bun.file(
            new URL(
              `../../fixtures/${companion?.fixture ?? "search-scenarios.ts"}`,
              import.meta.url,
            ),
          ).arrayBuffer(),
        )
        .digest("hex"),
      bun: Bun.version,
      cpu: cpus()[0]?.model,
      coreCount,
      split: developmentOnly ? "development" : "all",
      families: scenarios.length,
      queries: scenarios.reduce((sum, scenario) => sum + scenario.queries.length, 0),
      notes:
        "Synthetic, family-disjoint development/validation; no real-user accuracy claim. Diagnostic quality failures are reported, not gated or tuned away. Each case runs in a fresh child with a 120-second parent watchdog.",
    }),
  );

  const cases = [{ count: coreCount, profile: "background" }];

  for (const profile of ["background", "competition"]) {
    for (const count of developmentOnly || companion !== undefined
      ? [1_000]
      : [1_000, 10_000, 50_000])
      cases.push({ count, profile });
  }

  const failures: typeof cases = [];

  for (const scenario of cases) {
    const result = await runSearchProcess(new URL(import.meta.url), [
      "--case",
      String(scenario.count),
      scenario.profile,
      developmentOnly ? "development" : "all",
      ...(companion === undefined ? [] : [companion.flag]),
    ]);

    console.log(JSON.stringify({ phase: "case-exit", ...scenario, ...result }));

    if (result.status !== "completed") failures.push(scenario);
  }

  strictEqual(failures.length, 0, "Stress evaluation cases failed; inspect case-exit records.");
} else {
  strictEqual(
    process.argv.length,
    companion === undefined ? 6 : 7,
    "Usage: bun --conditions=development run scripts/studies/search/search-stress.ts [--development | --fresh | --communication]",
  );
  strictEqual(process.argv[2], "--case");
  const toolCount = Number(process.argv[3]);
  const profile = process.argv[4];
  const split = process.argv[5];
  ok([coreCount, 1_000, 10_000, 50_000].includes(toolCount));
  ok(profile === "background" || profile === "competition");
  ok(split === "development" || split === "all");
  evaluate(toolCount, profile, split);
}

function evaluate(
  toolCount: number,
  profile: "background" | "competition",
  split: "development" | "all",
) {
  const tools = createStressTools(toolCount, profile === "competition", scenarios);
  strictEqual(new Set(tools.map((tool) => tool.name)).size, toolCount);
  const baseline = createCatalog(createStressTools(coreCount, false, scenarios));
  const started = performance.now();
  const catalog = createCatalog(tools);
  const buildMs = performance.now() - started;

  const selected = scenarios.filter((scenario) => split === "all" || scenario.split === split);

  const results = selected.flatMap((scenario) => evaluateScenario(scenario, catalog, baseline));

  // Exact qualified names remain authoritative even when their words appear in many archives.
  for (const scenario of scenarios) {
    for (const tool of scenario.tools) strictEqual(catalog.search(tool.name)[0]?.name, tool.name);
  }

  const unsupported = results.filter((result) => !result.answerable);
  const failures = results.filter((result) => result.failure !== null);

  console.log(
    JSON.stringify({
      phase: "accuracy",
      profile,
      toolCount,
      buildMs,
      rssBytes: process.memoryUsage().rss,
      overall: summarize(results),
      splits: ["development", "validation"].map((split) => ({
        split,
        ...summarize(results.filter((result) => result.split === split)),
      })),
      categories: [...new Set(results.map((result) => result.kind))].map((kind) => ({
        kind,
        ...summarize(results.filter((result) => result.kind === kind)),
      })),
      unsupportedFalseMatches: unsupported.filter((result) => result.matches > 0).length,
      unsupportedQueries: unsupported.length,
      rankingDrift: {
        changedTop5: results.filter(
          (result) => JSON.stringify(result.top5) !== JSON.stringify(result.coreTop5),
        ).length,
        ndcgRegressions: results.filter(
          (result) =>
            result.answerable && result.metrics.ndcgAt5 + 1e-12 < result.coreMetrics.ndcgAt5,
        ).length,
      },
      failureCount: failures.length,
      failures,
      // Keep successful results too, so a later algorithm can be compared query by query.
      results,
    }),
  );
}

function evaluateScenario(scenario: SearchScenario, catalog: ToolCatalog, baseline: ToolCatalog) {
  const relevance: Record<string, 1 | 2> = {};

  for (const tool of scenario.tools) {
    if (tool.grade !== 0) relevance[tool.name] = tool.grade;
  }

  return scenario.queries.map((query) => {
    const matches = catalog.search(query.text).map((tool) => tool.name);
    const coreMatches = baseline.search(query.text).map((tool) => tool.name);
    const answerable = Object.keys(relevance).length > 0;
    const metrics = measureSearch(matches, relevance);
    let failure: string | null = null;

    if (!answerable && matches.length > 0) failure = "unsupported request returned tools";

    if (answerable && metrics.hitAt5 === 0) failure = "no relevant tool in top five";

    if (answerable && metrics.hitAt5 > 0 && metrics.hitAt1 === 0)
      failure = "first result is irrelevant";

    return {
      family: scenario.id,
      split: scenario.split,
      intent: scenario.intent,
      kind: query.kind,
      query: query.text,
      answerable,
      relevance,
      matches: matches.length,
      top5: matches.slice(0, 5),
      top20: matches.slice(0, 20),
      coreTop5: coreMatches.slice(0, 5),
      coreMetrics: measureSearch(coreMatches, relevance),
      metrics,
      failure,
    };
  });
}

type StressResult = ReturnType<typeof evaluateScenario>[number];

function summarize(results: readonly StressResult[]) {
  const answerable = results.filter((result) => result.answerable);
  const unsupported = results.filter((result) => !result.answerable);

  const families = [...new Set(answerable.map((result) => result.family))].map((family) => {
    const metrics = answerable.flatMap((result) =>
      result.family === family ? [result.metrics] : [],
    );

    return summarizeSearch(metrics);
  });

  return {
    queries: results.length,
    answerable: answerable.length,
    metrics:
      answerable.length === 0 ? null : summarizeSearch(answerable.map((result) => result.metrics)),
    families: families.length,
    familyMetrics: families.length === 0 ? null : summarizeSearch(families),
    unsupportedFalseMatchRate:
      unsupported.length === 0
        ? null
        : unsupported.filter((result) => result.matches > 0).length / unsupported.length,
  };
}

function createCatalog(tools: readonly SearchStressTool[]) {
  return ToolCatalog.create(
    Object.fromEntries(
      tools.map((tool) => [
        tool.name,
        {
          description: tool.description,
          execute: () => {
            throw new Error("Stress evaluation must never invoke tools.");
          },
        },
      ]),
    ),
  );
}

function validateScenarios(scenarios: readonly SearchScenario[]) {
  strictEqual(scenarios.length, companion?.families ?? 25);
  strictEqual(
    scenarios.filter((scenario) => scenario.tools.some((tool) => tool.grade > 0)).length,
    companion?.answerableFamilies ?? 20,
  );
  strictEqual(
    scenarios.filter((scenario) => scenario.split === "development").length,
    companion === undefined ? 12 : 0,
  );
  strictEqual(
    scenarios.filter((scenario) => scenario.split === "validation").length,
    companion?.families ?? 13,
  );
  strictEqual(new Set(scenarios.map((scenario) => scenario.id)).size, scenarios.length);
  strictEqual(
    scenarios.reduce((sum, scenario) => sum + scenario.queries.length, 0),
    companion === undefined ? 125 : companion.families * companion.queriesPerFamily,
  );

  const queries = new Set<string>();

  for (const scenario of scenarios) {
    ok(scenario.intent.length > 0);
    strictEqual(scenario.queries.length, companion?.queriesPerFamily ?? 5);

    for (const tool of scenario.tools) ok(tool.reason.length > 0);

    for (const query of scenario.queries) {
      ok(!queries.has(query.text), `Duplicate stress query: ${query.text}`);
      queries.add(query.text);
    }
  }

  const names = scenarios.flatMap((scenario) => scenario.tools.map((tool) => tool.name));
  strictEqual(new Set(names).size, names.length);
  deepStrictEqual(
    createStressTools(names.length, true, scenarios),
    createStressTools(names.length, false, scenarios),
  );
}
