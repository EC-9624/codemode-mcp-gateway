import { createBm25 } from "./bm25.ts";
import type { ToolDescription } from "./types.ts";

type ToolSnapshot<T extends ToolDescription> = {
  readonly tool: T;
  readonly text: string;
};

type IndexedTool<T extends ToolDescription> = {
  readonly tool: T;
  readonly name: string;
  readonly text: string;
};

/** Search only public metadata, never tool implementations or knowledge of particular servers. */
export function createToolSearch<T extends ToolDescription>(
  descriptions: Iterable<T>,
): (query: string) => T[] {
  // Snapshot descriptive text eagerly so caller mutations to inputSchema cannot drift search.
  let snapshots: ToolSnapshot<T>[] | undefined = Array.from(descriptions, (tool) => ({
    tool,
    text: [tool.name, tool.description, ...schemaText(tool.inputSchema)].join("\n"),
  }));

  let run: ((trimmed: string, normalized: string) => T[]) | undefined;

  return (query) => {
    const trimmed = query.trim();

    if (trimmed === "") return [];

    if (run === undefined) {
      const items = snapshots ?? [];
      snapshots = undefined;
      run = buildToolSearch(items);
    }

    return run(trimmed, trimmed.toLowerCase());
  };
}

function buildToolSearch<T extends ToolDescription>(
  snapshots: readonly ToolSnapshot<T>[],
): (trimmed: string, normalized: string) => T[] {
  if (snapshots.length === 0) return () => [];

  const entries: IndexedTool<T>[] = [];
  const corpus: string[][] = [];

  for (const snapshot of snapshots) {
    entries.push({
      tool: snapshot.tool,
      name: snapshot.tool.name.toLowerCase(),
      text: snapshot.text.toLowerCase(),
    });
    corpus.push(tokenize(snapshot.text));
  }

  const score = createBm25(corpus);

  return (trimmed, normalized) => {
    // Preserve original casing for camelCase/PascalCase splitting during tokenization.
    const scores = score(tokenize(trimmed));
    const matches: { tool: T; exact: boolean; score: number }[] = [];

    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];

      if (entry === undefined) continue;

      const exact = entry.name === normalized;
      const value = scores[index] ?? 0;

      // Partial identifiers and punctuation remain discoverable, but never outrank token matches.
      if (exact || value > 0 || entry.text.includes(normalized)) {
        matches.push({ tool: entry.tool, exact, score: value });
      }
    }

    matches.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);

    return matches.map((match) => match.tool);
  };
}

const segmenter = new Intl.Segmenter("und", { granularity: "word" });

function tokenize(text: string): string[] {
  const normalized = text
    .normalize("NFKC")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase();

  const words = normalized.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];

  return words.flatMap((word) => {
    if (!/^[a-z0-9]+$/u.test(word)) {
      return Array.from(segmenter.segment(word)).flatMap((part) =>
        part.isWordLike ? [part.segment] : [],
      );
    }

    const alias = pluralAlias(word);

    return alias === undefined ? [word] : [word, alias];
  });
}

const pluralExceptions = new Set([
  "alias",
  "atlas",
  "bias",
  "canvas",
  "chaos",
  "cosmos",
  "diabetes",
  "herpes",
  "lens",
  "measles",
  "news",
  "series",
  "species",
]);

/** Limited English plural aliases; never rewrite alphanumeric identifiers or exact tool paths. */
function pluralAlias(token: string): string | undefined {
  if (
    token.length < 4 ||
    !/^[a-z]+$/u.test(token) ||
    !token.endsWith("s") ||
    /(?:ss|us|is|ics)$/u.test(token) ||
    pluralExceptions.has(token)
  )
    return undefined;

  if (token.length > 4 && /[^aeiou]ies$/u.test(token)) return token.slice(0, -3) + "y";

  if (/(?:ches|shes|xes|zzes|sses)$/u.test(token)) return token.slice(0, -2);

  return token.slice(0, -1);
}

const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

const SCHEMA_CHILD_KEYS = new Set([
  "items",
  "prefixItems",
  "additionalProperties",
  "contains",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
]);

/** Index descriptive schema fields, not JSON syntax, defaults, URLs, or arbitrary extension values. */
function schemaText(schema: unknown): string[] {
  const parts: string[] = [];
  const pending: unknown[] = [schema];
  const visited = new Set<object>();

  while (pending.length > 0) {
    const node = pending.pop();

    if (typeof node !== "object" || node === null || visited.has(node)) continue;

    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) pending.push(item);

      continue;
    }

    const fields: readonly [string, unknown][] = Object.entries(node);

    for (const [key, value] of fields) {
      if (
        (key === "title" || key === "description" || key === "const") &&
        typeof value === "string"
      ) {
        parts.push(value);
        continue;
      }

      if (key === "enum" && Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string") parts.push(item);
        }

        continue;
      }

      if (
        SCHEMA_MAP_KEYS.has(key) &&
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        for (const [name, field] of Object.entries(value)) {
          if (key === "properties") parts.push(name);

          pending.push(field);
        }

        continue;
      }

      if (SCHEMA_CHILD_KEYS.has(key)) pending.push(value);
    }
  }

  return parts;
}
