const k1 = 1.2;
const b = 0.75;

export type Bm25Term = { term: string; weight: number };

/** Historical weighted BM25 used by the superseded heuristic ranker. */
export function createBm25<T>(corpus: Iterable<{ value: T; tokens: readonly string[] }>) {
  const documents = [...corpus].map((document) => {
    const frequencies = new Map<string, number>();

    for (const token of document.tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);

    return { value: document.value, frequencies, length: document.tokens.length };
  });

  const documentFrequencies = new Map<string, number>();

  for (const document of documents) {
    for (const term of document.frequencies.keys())
      documentFrequencies.set(term, (documentFrequencies.get(term) ?? 0) + 1);
  }

  const idf = new Map(
    [...documentFrequencies].map(([term, count]) => [
      term,
      Math.log1p((documents.length - count + 0.5) / (count + 0.5)),
    ]),
  );

  const averageLength =
    documents.reduce((sum, document) => sum + document.length, 0) / documents.length || 1;

  return (tokens: readonly Bm25Term[]) => {
    const terms = new Map<string, number>();

    for (const token of tokens)
      terms.set(token.term, Math.max(terms.get(token.term) ?? 0, token.weight));

    return documents.map((document) => {
      let score = 0;
      const normalization = k1 * (1 - b + (b * document.length) / averageLength);

      for (const [term, weight] of terms) {
        const frequency = document.frequencies.get(term) ?? 0;

        if (frequency === 0) continue;

        score +=
          (weight * (idf.get(term) ?? 0) * frequency * (k1 + 1)) / (frequency + normalization);
      }

      return { value: document.value, score };
    });
  };
}
