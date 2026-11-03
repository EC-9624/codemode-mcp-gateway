export type SearchVisibility = "private" | "public";

type VisibilityScope =
  | { readonly kind: "unspecified" }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "specified"; readonly value: SearchVisibility };

type VisibilityHints = {
  readonly communication: boolean;
  readonly scope: VisibilityScope;
  readonly excluded: ReadonlySet<SearchVisibility>;
};

const noVisibility: VisibilityHints = {
  communication: false,
  scope: { kind: "unspecified" },
  excluded: new Set(),
};

const unspecifiedCommunication: VisibilityHints = {
  communication: true,
  scope: noVisibility.scope,
  excluded: noVisibility.excluded,
};

/** Communication-audience hints only: private keys and namespace names do not establish visibility. */
export function searchVisibility(source: string): VisibilityHints {
  const text = source
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[-_]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  if (
    !/\b(?:notes?|comments?|annotations?|repl(?:y|ies)|responses?|messages?|emails?)\b/u.test(text)
  )
    return noVisibility;

  const positive = new Set<SearchVisibility>();
  const excluded = new Set<SearchVisibility>();

  const record = (visibility: SearchVisibility, index: number) => {
    const prefix = text.slice(Math.max(0, index - 160), index);

    const negated =
      /\b(?:not|never|without|no|cannot|can't|can not|don't|do not)\s+(?:(?:a|an|any|the|be|is|are|private|internal|public|staff|only)\s+){0,4}$/u.test(
        prefix,
      );

    const deniedAction =
      /\b(?:not|never|without|no|cannot|can't|can not|don't|do not)\s+(?:(?:a|an|any|the|new|private|internal|public|staff|only|make|making|create|creating|add|adding|write|writing|send|sending|post|posting|publish|publishing|produce|producing|note|notes|comment|comments|reply|replies|response|responses|message|messages)\s+){0,5}$/u.test(
        prefix,
      );

    // A denied write capability says nothing about the audience of an existing history/read result.
    if (deniedAction && !negated) return;

    (negated ? excluded : positive).add(visibility);
  };

  // Lookahead preserves overlapping qualifiers, so "public and private notes" remains ambiguous.
  for (const match of text.matchAll(
    /\b(private|internal|staff(?:\s+only)?|public|external|customer\s+(?:facing|visible))\b(?=\s+(?:(?:private|internal|staff|only|public|external|support|ticket|case|discussion|draft|new|existing|and|or)\s+){0,4}(?:notes?|comments?|annotations?|repl(?:y|ies)|responses?|messages?|emails?)\b)/gu,
  )) {
    const qualifier = match[1];

    if (qualifier === undefined) continue;

    record(
      qualifier === "private" || qualifier === "internal" || qualifier.startsWith("staff")
        ? "private"
        : "public",
      match.index,
    );
  }

  for (const match of text.matchAll(
    /\b(?:for\s+(?:our\s+)?staff|staff\s+only|visible\s+only\s+to\s+(?:staff|our\s+team)|not\s+visible\s+to\s+(?:the\s+)?(?:customer|requester|client)s?|(?:customer|requester|client)s?\s+(?:cannot|can't|can not)\s+see)\b/gu,
  ))
    record("private", match.index);

  for (const match of text.matchAll(
    /\b(?:visible\s+to\s+(?:the\s+)?(?:customer|requester|client)s?|(?:customer|requester|client)s?\s+(?:can|may)\s+see)\b/gu,
  ))
    record("public", match.index);

  for (const visibility of excluded) positive.delete(visibility);

  if (positive.size > 1) return { communication: true, scope: { kind: "ambiguous" }, excluded };

  const visibility = [...positive][0];

  if (visibility !== undefined)
    return { communication: true, scope: { kind: "specified", value: visibility }, excluded };

  return excluded.size === 0
    ? unspecifiedCommunication
    : { communication: true, scope: { kind: "unspecified" }, excluded };
}

/** A primary audience declaration overrides the action name; instructional mentions are not declarations. */
export function toolVisibility(
  actionWords: readonly string[],
  description: string,
): VisibilityHints {
  const sentence = description.split(/[.!?\n]/u, 1)[0] ?? "";

  const primary =
    sentence.split(
      /\b(?:about|mentioning|describing|including|instructions|of|how to)\b/iu,
      1,
    )[0] ?? "";

  const declared = searchVisibility(primary);
  const full = searchVisibility(sentence);

  if (declared.scope.kind === "ambiguous") return declared;

  if (declared.scope.kind === "specified") {
    if (full.excluded.has(declared.scope.value))
      return {
        communication: declared.communication,
        scope: { kind: "unspecified" },
        excluded: full.excluded,
      };

    return {
      communication: declared.communication,
      scope: declared.scope,
      excluded: full.excluded,
    };
  }

  if (
    /\b(?:instructions|guide|documentation|help text|how to)\b/iu.test(sentence) ||
    /^\s*(?:cannot|can't|never|not|no|do not)\b/iu.test(sentence)
  )
    return {
      communication: full.communication,
      scope: { kind: "unspecified" },
      excluded: full.excluded,
    };

  const named = searchVisibility(actionWords.join(" "));

  if (named.scope.kind === "specified" && !full.excluded.has(named.scope.value)) {
    return { communication: named.communication, scope: named.scope, excluded: full.excluded };
  }

  return full.scope.kind === "unspecified"
    ? full
    : { communication: full.communication, scope: declared.scope, excluded: full.excluded };
}
