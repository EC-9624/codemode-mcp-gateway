import { ok, strictEqual } from "node:assert";
import { ToolCatalog } from "@codemode-mcp-gateway/mcp";
import {
  searchCorpus,
  searchJudgments,
  type SearchJudgment,
} from "../../fixtures/search-corpus.ts";
import {
  searchValidationCorpus,
  searchValidationJudgments,
} from "../../fixtures/search-validation.ts";
import {
  measureSearch,
  summarizeSearch,
  verifySearchMetrics,
} from "../../support/search-metrics.ts";

strictEqual(
  process.argv.length,
  2,
  "Usage: bun --conditions=development run scripts/studies/search/search-evaluation.ts",
);

verifySearchMetrics();

const original = evaluate(searchCorpus, searchJudgments);
const validation = evaluate(searchValidationCorpus, searchValidationJudgments);
const { results, baseline, current } = original;
const answerable = results.filter((result) => result.answerable);
const existingMatches = answerable.filter((result) => result.baseline.top5.length > 0);

ok(existingMatches.length > 0, "Include queries the baseline already matched.");

const existingBaseline = summarizeSearch(existingMatches.map((result) => result.baseline));
const existingCurrent = summarizeSearch(existingMatches.map((result) => result.current));

console.log(
  JSON.stringify(
    {
      corpus: "synthetic-v1",
      metricSanityChecks: "passed",
      existingMatches: {
        queryCount: existingMatches.length,
        baseline: existingBaseline,
        current: existingCurrent,
      },
      ...original,
      validation,
    },
    null,
    2,
  ),
);

ok(current.ndcgAt5 > baseline.ndcgAt5 + 0.02, "NDCG@5 must improve by more than 0.02.");

ok(
  existingCurrent.ndcgAt5 > existingBaseline.ndcgAt5,
  "Improve queries the baseline already matched.",
);

ok(current.mrrAt5 >= baseline.mrrAt5, "MRR@5 must not regress.");

ok(current.recallAt5 >= baseline.recallAt5, "Recall@5 must not regress.");

for (const dataset of [original, validation]) {
  for (const result of dataset.results) {
    if (!result.answerable) {
      strictEqual(result.current.top5.length, 0, `Unexpected matches for ${result.name}.`);
      continue;
    }

    ok(
      result.current.ndcgAt5 + 1e-12 >= result.baseline.ndcgAt5,
      `NDCG@5 regressed for ${result.name}.`,
    );
    ok(
      result.current.recallAt5 + 1e-12 >= result.baseline.recallAt5,
      `Recall@5 regressed for ${result.name}.`,
    );
  }
}

type SearchTool = { readonly name: string; readonly description: string };

function evaluate(corpus: readonly SearchTool[], judgments: readonly SearchJudgment[]) {
  const names = new Set(corpus.map((tool) => tool.name));
  strictEqual(names.size, corpus.length, "Corpus names must be unique.");
  strictEqual(
    new Set(judgments.map((judgment) => judgment.name)).size,
    judgments.length,
    "Judgment names must be unique.",
  );

  for (const judgment of judgments) {
    for (const name of Object.keys(judgment.relevance))
      ok(names.has(name), `Unknown relevance label ${name}.`);
  }

  const catalog = ToolCatalog.create(
    Object.fromEntries(
      corpus.map((tool) => [
        tool.name,
        {
          description: tool.description,
          execute: () => {
            throw new Error("Search evaluation must not invoke tools.");
          },
        },
      ]),
    ),
  );

  const results = judgments.map((judgment) => {
    const baseline = legacySearch(corpus, judgment.query);
    const current = catalog.search(judgment.query).map((tool) => tool.name);

    return {
      name: judgment.name,
      family: judgment.family ?? judgment.name,
      query: judgment.query,
      answerable: Object.keys(judgment.relevance).length > 0,
      baseline: { top5: baseline.slice(0, 5), ...measureSearch(baseline, judgment.relevance) },
      current: { top5: current.slice(0, 5), ...measureSearch(current, judgment.relevance) },
    };
  });

  const answerable = results.filter((result) => result.answerable);
  const negatives = results.filter((result) => !result.answerable);
  ok(answerable.length > 0 && negatives.length > 0, "Evaluate positive and negative queries.");

  const families = [...new Set(answerable.map((result) => result.family))].map((name) => {
    const members = answerable.filter((result) => result.family === name);

    return {
      name,
      queryCount: members.length,
      baseline: summarizeSearch(members.map((result) => result.baseline)),
      current: summarizeSearch(members.map((result) => result.current)),
    };
  });

  return {
    toolCount: corpus.length,
    queryCount: results.length,
    baseline: summarizeSearch(answerable.map((result) => result.baseline)),
    current: summarizeSearch(answerable.map((result) => result.current)),
    families: {
      count: families.length,
      baseline: summarizeSearch(families.map((family) => family.baseline)),
      current: summarizeSearch(families.map((family) => family.current)),
      results: families,
    },
    noAnswer: {
      total: negatives.length,
      baselineCorrect: negatives.filter((result) => result.baseline.top5.length === 0).length,
      currentCorrect: negatives.filter((result) => result.current.top5.length === 0).length,
    },
    regressions: answerable.flatMap((result) =>
      result.current.ndcgAt5 + 1e-12 < result.baseline.ndcgAt5 ? [result.name] : [],
    ),
    results,
  };
}

/** Frozen pre-BM25 ranking, intentionally kept independent of the new index/tokenizer. */
function legacySearch(corpus: readonly SearchTool[], query: string): string[] {
  const terms = [...new Set(query.toLowerCase().trim().split(/\s+/u).filter(Boolean))];

  return corpus
    .flatMap((tool) => {
      const name = tool.name.toLowerCase();
      const text = `${name} ${tool.description.toLowerCase()}`;
      const score = terms.filter((term) => text.includes(term)).length;

      if (score === 0) return [];

      return [
        {
          name: tool.name,
          nameScore: terms.filter((term) => name.includes(term)).length,
          score,
        },
      ];
    })
    .sort((a, b) => b.nameScore - a.nameScore || b.score - a.score)
    .map((match) => match.name);
}
