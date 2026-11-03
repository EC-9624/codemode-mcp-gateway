import { ok, strictEqual } from "node:assert";

export type SearchRelevance = Readonly<Record<string, 1 | 2>>;

export type SearchMetrics = ReturnType<typeof measureSearch>;

export function measureSearch(ranked: readonly string[], relevance: SearchRelevance) {
  const grades = ranked.slice(0, 5).map((name) => relevance[name] ?? 0);
  const ideal = Object.values(relevance).sort((a, b) => b - a);
  const first = grades.findIndex((grade) => grade > 0);
  const idealGain = discountedGain(ideal.slice(0, 5));
  const relevantAt20 = ranked.slice(0, 20).filter((name) => (relevance[name] ?? 0) > 0).length;

  return {
    hitAt1: Number((grades[0] ?? 0) > 0),
    directAt1: Number(grades[0] === 2),
    hitAt5: Number(first !== -1),
    hitAt20: Number(relevantAt20 > 0),
    recallAt20: ideal.length === 0 ? 0 : relevantAt20 / ideal.length,
    precisionAt5: grades.filter((grade) => grade > 0).length / 5,
    irrelevantAt5: grades.filter((grade) => grade === 0).length,
    mrrAt5: first === -1 ? 0 : 1 / (first + 1),
    ndcgAt5: idealGain === 0 ? 0 : discountedGain(grades) / idealGain,
    recallAt5: ideal.length === 0 ? 0 : grades.filter((grade) => grade > 0).length / ideal.length,
  };
}

export function summarizeSearch(metrics: readonly SearchMetrics[]) {
  ok(metrics.length > 0, "Cannot average an empty set of search metrics.");

  return {
    hitAt1: average(metrics, "hitAt1"),
    directAt1: average(metrics, "directAt1"),
    hitAt5: average(metrics, "hitAt5"),
    hitAt20: average(metrics, "hitAt20"),
    recallAt20: average(metrics, "recallAt20"),
    precisionAt5: average(metrics, "precisionAt5"),
    irrelevantAt5: average(metrics, "irrelevantAt5"),
    mrrAt5: average(metrics, "mrrAt5"),
    ndcgAt5: average(metrics, "ndcgAt5"),
    recallAt5: average(metrics, "recallAt5"),
  };
}

/** Hand-calculated checks shared by both evaluation entry points, not ranker-derived expectations. */
export function verifySearchMetrics() {
  const perfect = measureSearch(["direct", "related"], { direct: 2, related: 1 });
  strictEqual(perfect.hitAt1, 1);
  strictEqual(perfect.directAt1, 1);
  strictEqual(perfect.hitAt5, 1);
  strictEqual(perfect.precisionAt5, 0.4);
  strictEqual(perfect.irrelevantAt5, 0);
  strictEqual(perfect.mrrAt5, 1);
  strictEqual(perfect.ndcgAt5, 1);
  strictEqual(perfect.recallAt5, 1);

  const displaced = measureSearch(["irrelevant", "related"], { direct: 2, related: 1 });
  strictEqual(displaced.hitAt1, 0);
  strictEqual(displaced.directAt1, 0);
  strictEqual(displaced.mrrAt5, 0.5);
  strictEqual(displaced.recallAt5, 0.5);
  strictEqual(displaced.irrelevantAt5, 1);
  ok(Math.abs(displaced.ndcgAt5 - 1 / Math.log2(3) / (3 + 1 / Math.log2(3))) < 1e-12);

  const displacedDirect = measureSearch(["irrelevant", "direct"], { direct: 2, related: 1 });
  ok(Math.abs(displacedDirect.ndcgAt5 - 3 / Math.log2(3) / (3 + 1 / Math.log2(3))) < 1e-12);

  const beyondCutoff = measureSearch(["one", "two", "three", "four", "five", "direct"], {
    direct: 2,
  });

  strictEqual(beyondCutoff.mrrAt5, 0);
  strictEqual(beyondCutoff.ndcgAt5, 0);
  strictEqual(beyondCutoff.recallAt5, 0);
  strictEqual(beyondCutoff.irrelevantAt5, 5);
  strictEqual(beyondCutoff.hitAt20, 1);
  strictEqual(beyondCutoff.recallAt20, 1);
  strictEqual(measureSearch(["related"], { related: 1 }).directAt1, 0);
  strictEqual(summarizeSearch([perfect, displaced]).hitAt1, 0.5);
}

function discountedGain(grades: readonly number[]): number {
  return grades.reduce((sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2), 0);
}

function average(metrics: readonly SearchMetrics[], key: keyof SearchMetrics) {
  return metrics.reduce((sum, metric) => sum + metric[key], 0) / metrics.length;
}
