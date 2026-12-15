const k1 = 1.2;
const b = 0.75;
const EMPTY_SCORES = new Float64Array(0);

type TermEntry = {
  readonly idf: number;
  // Interleaved [documentIndex, termFrequency, ...] pairs.
  readonly postings: readonly number[];
};

/** Snapshot corpus statistics into an inverted index without domain-specific ranking policy. */
export function createBm25(corpus: readonly (readonly string[])[]) {
  const count = corpus.length;
  const postingsByTerm = new Map<string, number[]>();
  const lengths = new Uint32Array(count);
  const frequencies = new Map<string, number>();
  let totalLength = 0;

  for (let doc = 0; doc < count; doc++) {
    const tokens = corpus[doc] ?? [];
    lengths[doc] = tokens.length;
    totalLength += tokens.length;
    frequencies.clear();

    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);

    for (const [term, frequency] of frequencies) {
      let postings = postingsByTerm.get(term);

      if (postings === undefined) {
        postings = [];
        postingsByTerm.set(term, postings);
      }

      postings.push(doc, frequency);
    }
  }

  const averageLength = totalLength / count || 1;
  const normalizations = new Float64Array(count);

  for (let doc = 0; doc < count; doc++) {
    normalizations[doc] = k1 * (1 - b + (b * (lengths[doc] ?? 0)) / averageLength);
  }

  const terms = new Map<string, TermEntry>();

  for (const [term, postings] of postingsByTerm) {
    const documentFrequency = postings.length / 2;
    const idf = Math.log1p((count - documentFrequency + 0.5) / (documentFrequency + 0.5));
    terms.set(term, { idf, postings });
  }

  return (tokens: readonly string[]): Float64Array => {
    const unique = new Set(tokens);

    if (unique.size === 0) return EMPTY_SCORES;

    const scores = new Float64Array(count);

    for (const term of unique) {
      const entry = terms.get(term);

      if (entry === undefined) continue;

      const postings = entry.postings;

      for (let offset = 0; offset < postings.length; offset += 2) {
        const doc = postings[offset];
        const frequency = postings[offset + 1];

        if (doc === undefined || frequency === undefined) continue;

        const normalization = normalizations[doc] ?? 0;

        scores[doc] =
          (scores[doc] ?? 0) + (entry.idf * frequency * (k1 + 1)) / (frequency + normalization);
      }
    }

    return scores;
  };
}
