import { createBm25 } from "./bm25.ts";
import { type ToolDescription } from "./types.ts";

/** Search only public metadata, never tool implementations or knowledge of particular servers. */
export function createToolSearch<T extends ToolDescription>(
  descriptions: Iterable<T>,
): (query: string) => T[] {
  const score = createBm25(
    [...descriptions].map((tool) => {
      const text = [tool.name, tool.description, ...schemaText(tool.inputSchema)].join("\n");

      return {
        value: { tool, name: tool.name.toLowerCase(), text: text.toLowerCase() },
        tokens: tokenize(text),
      };
    }),
  );

  return (query) => {
    const normalized = query.toLowerCase().trim();

    if (normalized === "") return [];

    const terms = tokenize(normalized);

    return score(terms)
      .map((match) => ({
        tool: match.value.tool,
        exact: match.value.name === normalized,
        score: match.score,
        // Partial identifiers and punctuation remain discoverable, but never outrank token matches.
        partial: match.value.text.includes(normalized),
      }))
      .filter((match) => match.exact || match.score > 0 || match.partial)
      .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score)
      .map((match) => match.tool);
  };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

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
      )
        parts.push(value);

      if (key === "enum" && Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string") parts.push(item);
        }
      }

      if (
        ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"].includes(
          key,
        ) &&
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        for (const [name, field] of Object.entries(value)) {
          if (key === "properties") parts.push(name);

          pending.push(field);
        }
      }

      if (
        [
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
        ].includes(key)
      )
        pending.push(value);
    }
  }

  return parts;
}
