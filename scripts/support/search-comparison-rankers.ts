/** Frozen, domain-independent comparison ports; not production search policy.
 * Pi: c9f4c7b9fcd0f3e6b5bbc35c7c9b6cda35580eb8, coding-agent/extensions/tool-search/tool.ts.
 * OpenCode: 0b211e7d994d370288cb59b551dbd2c61596dbec, codemode/src/tool-runtime.ts.
 * MIT-licensed upstream code; see fixtures/search-comparison/LICENSE-*.txt and README.md.
 * Ports return all candidates so Recall@20/counts are comparable, rather than upstream default limits.
 */
export type ComparisonDocument = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly namespace: string;
};

export type MetadataTrack = "text" | "enriched";

export type Rank = (query: string) => string[];

/** Property names and descriptions, not enum values or schema titles (as in Pi's builder). */
export function schemaWords(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return [];

  const parts: string[] = [];

  if ("description" in schema && typeof schema.description === "string")
    parts.push(schema.description);

  if (
    "properties" in schema &&
    typeof schema.properties === "object" &&
    schema.properties !== null
  ) {
    for (const [name, field] of Object.entries(schema.properties))
      parts.push(name, ...schemaWords(field));
  }

  if ("items" in schema) parts.push(...schemaWords(schema.items));

  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (key in schema) {
      const variants: unknown = Object.getOwnPropertyDescriptor(schema, key)?.value;

      if (Array.isArray(variants)) {
        for (const variant of variants) parts.push(...schemaWords(variant));
      }
    }
  }

  return parts;
}

export function enrichedDescription(document: ComparisonDocument): string {
  return [document.description, ...schemaWords(document.inputSchema), document.namespace].join(
    "\n",
  );
}

/** OpenCode's raw JSON Schema adapter indexes top-level input properties, unlike Pi's recursive walk. */
function openCodeSchemaWords(schema: unknown): string[] {
  if (
    typeof schema !== "object" ||
    schema === null ||
    !("properties" in schema) ||
    typeof schema.properties !== "object" ||
    schema.properties === null
  )
    return [];

  return Object.entries(schema.properties).flatMap(([name, field]) => {
    const value: unknown = field;

    if (
      typeof value === "object" &&
      value !== null &&
      "description" in value &&
      typeof value.description === "string"
    )
      return [name, value.description];

    return [name];
  });
}

const stopWords = new Set(
  "a an and are as at be by for from in is it of on or that the this to with".split(" "),
);

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function piTokens(text: string): string[] {
  const normalized = text
    .normalize("NFC")
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ");

  const words = /^[a-z0-9 ]*$/u.test(normalized)
    ? normalized.split(" ")
    : Array.from(segmenter.segment(normalized), (part) => (part.isWordLike ? part.segment : ""));

  return words.flatMap((word) => {
    if (word.length === 0 || stopWords.has(word)) return [];

    if (!/^[a-z0-9]+$/u.test(word)) return [word];

    if (word.length > 4 && word.endsWith("ies")) return [word.slice(0, -3) + "y"];

    if (word.length > 4 && /(ches|shes|sses|xes|zes)$/u.test(word)) return [word.slice(0, -2)];

    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return [word.slice(0, -1)];

    return [word];
  });
}

function piName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_$]/gu, "_");
}

/** Keeps Pi's query-time indexing; setup/query timings must not imply equivalent lifecycle optimization. */
export function piSearch(documents: readonly ComparisonDocument[], track: MetadataTrack): Rank {
  return (query) => {
    const terms = new Set(piTokens(query));

    if (terms.size === 0 || documents.length === 0) return [];

    const indexed = documents.map((document) => {
      const text =
        track === "text"
          ? document.description
          : [document.description, ...schemaWords(document.inputSchema)].join(" ");

      const counts = new Map<string, number>();

      for (const term of piTokens(text)) counts.set(term, (counts.get(term) ?? 0) + 1);

      return {
        name: document.name,
        nameTerms: new Set(piTokens(document.name)),
        local: [...new Set(piTokens(document.name.split("__").at(-1) ?? document.name))],
        counts,
        length: [...counts.values()].reduce((sum, count) => sum + count, 0),
        namespace: new Set(piTokens(track === "enriched" ? document.namespace : "")),
      };
    });

    const average =
      indexed.reduce((sum, document) => sum + document.length, 0) / indexed.length || 1;

    const idf = new Map(
      [...terms].map((term) => {
        const count = indexed.filter(
          (document) =>
            document.nameTerms.has(term) ||
            document.counts.has(term) ||
            document.namespace.has(term),
        ).length;

        return [term, Math.log(1 + (indexed.length - count + 0.5) / (count + 0.5))] as const;
      }),
    );

    const fullNameBonus = [...idf.values()].reduce((sum, value) => sum + value, 0);
    const exact = piName(query);

    return indexed
      .flatMap((document) => {
        const norm = 1.2 * (1 - 0.75 + (0.75 * document.length) / average);
        let score = 0;
        let covered = 0;

        for (const term of terms) {
          const count = document.counts.get(term) ?? 0;

          const weight =
            Number(document.nameTerms.has(term)) * 3 +
            Number(document.namespace.has(term)) * 0.5 +
            (count * 2.2) / (count + norm);

          if (weight > 0) covered++;

          score += (idf.get(term) ?? 0) * weight;
        }

        if (score === 0) return [];

        if (document.local.length > 0 && document.local.every((term) => terms.has(term)))
          score += fullNameBonus;

        const name = piName(document.name);

        return [
          {
            name: document.name,
            score,
            covered,
            exact: name === exact || name.endsWith(`__${exact}`),
          },
        ];
      })
      .sort(
        (a, b) => Number(b.exact) - Number(a.exact) || b.covered - a.covered || b.score - a.score,
      )
      .map((match) => match.name);
  };
}

function openCodeTokens(query: string): string[] {
  return query
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((term) => term.length > 0 && term !== "*");
}

/** OpenCode ranks paths/descriptions and a lower-weight namespace/input-property search field. */
export function openCodeSearch(
  documents: readonly ComparisonDocument[],
  track: MetadataTrack,
): Rank {
  const indexed = documents.map((document) => ({
    ...document,
    pathWords: openCodeTokens(document.name),
    text: [
      document.name,
      document.description,
      ...(track === "enriched"
        ? [document.namespace, ...openCodeSchemaWords(document.inputSchema)]
        : []),
    ]
      .join("\n")
      .toLowerCase(),
  }));

  return (query) => {
    const trimmed = query.trim();
    const path = trimmed.startsWith("tools.") ? trimmed.slice(6) : trimmed;
    const exact = indexed.find((entry) => entry.name === path);

    if (exact !== undefined) return [exact.name];

    const terms = openCodeTokens(query).map((term) => {
      const forms = [term];

      if (term.endsWith("es") && term.length > 3) forms.push(term.slice(0, -2));

      if (term.endsWith("s") && term.length > 2) forms.push(term.slice(0, -1));

      return forms;
    });

    return indexed
      .flatMap((entry) => {
        const name = entry.name.toLowerCase();
        const description = entry.description.toLowerCase();

        const score = terms.reduce(
          (total, forms) =>
            total +
            Number(forms.some((form) => name === form || name.endsWith(`.${form}`))) * 20 +
            Number(forms.some((form) => entry.pathWords.includes(form))) * 12 +
            Number(forms.some((form) => name.includes(form))) * 8 +
            Number(forms.some((form) => description.includes(form))) * 4 +
            Number(forms.some((form) => entry.text.includes(form))) * 2,
          0,
        );

        return terms.length === 0 || score > 0 ? [{ name: entry.name, score }] : [];
      })
      .sort((a, b) => b.score - a.score || compare(a.name, b.name))
      .map((match) => match.name);
  };
}

function compare(a: string, b: string): number {
  if (a < b) return -1;

  if (a > b) return 1;

  return 0;
}
