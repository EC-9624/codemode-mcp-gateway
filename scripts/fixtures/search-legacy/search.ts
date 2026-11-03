import { createBm25 } from "./bm25.ts";
import {
  canCorrectSpelling,
  contactSubject,
  conversationalWords,
  expandSearchAbbreviations,
  knownLanguageWord,
  searchAbbreviations,
  searchIntent,
  searchTokens,
  toolDocumentationOnly,
  toolOperation,
} from "./search-language.ts";
import { toolVisibility } from "./search-visibility.ts";
import {
  invoiceCollectionRequest,
  invoiceTerms,
  paymentFilterAlternative,
  paymentPreference,
  toolPayment,
  toolPaymentFilters,
  toolInvoiceObject,
} from "./search-payment.ts";
import { searchWebhook, toolWebhook, webhookPreference } from "./search-webhook.ts";
import { attendeeSchedulingRequest, schedulingPreference, toolSchedulingRole } from "./search-scheduling.ts";

type SearchDocument = { readonly name: string; readonly description: string };

/** Index only searchable text while returning the caller's complete metadata unchanged. */
export function createToolSearch<T extends SearchDocument>(
  descriptions: Iterable<T>,
): (query: string) => T[] {
  const documents = [...descriptions].map((tool) => {
    const text = `${tool.name} ${tool.description}`;
    const literalTokens = searchTokens(text);
    const abbreviations = searchAbbreviations(literalTokens);
    const tokens = expandSearchAbbreviations(literalTokens, abbreviations);

    // Later sentences, report links, and denied outputs are not the tool's primary declaration.
    const declaration =
      tool.description.split(
        /[.!?;\n]|\b(?:links? to|references? to|instructions? for|mentions?|cannot|can't|does not|do not|not|never|without)\b/iu,
        1,
      )[0] ?? "";

    const declarationTokens = expandSearchAbbreviations(searchTokens(declaration), abbreviations);

    return {
      value: {
        tool,
        name: tool.name.toLowerCase(),
        nameTokens: new Set(expandSearchAbbreviations(searchTokens(tool.name), abbreviations)),
        tokens: new Set(tokens),
        // Search tokens contain no spaces, so padded membership preserves whole-token boundaries without another Set.
        declaration: ` ${declarationTokens.join(" ")} `,
        text: text.toLowerCase(),
        operation: toolOperation(tool.name, tool.description),
        timeUpdate: declaresCalendarTimeUpdate(tool.description),
        documentationOnly: toolDocumentationOnly(tool.description),
        payment: toolPayment(tool.description),
        paymentFilters: toolPaymentFilters(tool.description),
        invoiceObject: toolInvoiceObject(tool.description),
        contact: contactSubject(literalTokens),
        webhook: toolWebhook(tool.description),
        scheduling: toolSchedulingRole(tool.description),
        audience: toolVisibility(
          searchTokens(tool.name.split(".").at(-1) ?? tool.name),
          tool.description,
        ),
      },
      tokens,
    };
  });

  const knownWords = new Set<string>();
  const spellingWords = new Map<number, Set<string>>();

  for (const document of documents) {
    for (const token of document.tokens) {
      if (/^[a-z]+$/u.test(token)) knownWords.add(token);
    }

    for (const token of document.tokens) {
      if (token.length < 4 || token.length > 32 || !/^[a-z]+$/u.test(token)) continue;

      const words = spellingWords.get(token.length) ?? new Set<string>();
      words.add(token);
      spellingWords.set(token.length, words);
    }
  }

  const score = createBm25(documents);

  return (query) => {
    const normalized = query.toLowerCase().trim();

    if (normalized === "") return [];

    const fragments = [...new Set(normalized.split(/\s+/u))];
    const tokens = [...new Set(searchTokens(normalized))];
    const meaningful = tokens.filter((term) => !conversationalWords.has(term));
    const meaningfulTerms = meaningful.length > 0 ? meaningful : tokens;
    const abbreviations = searchAbbreviations(meaningfulTerms);

    const correctedWords = new Set<string>();
    const replacements = new Map<string, string>();

    const corrections = meaningfulTerms.slice(0, 8).flatMap((term) => {
      if (knownWords.has(term) || abbreviations.some((candidate) => candidate.short === term))
        return [];

      const candidates = correctSpelling(term, spellingWords);

      if (candidates.length > 0) correctedWords.add(term);

      const only = candidates.length === 1 ? candidates[0] : undefined;

      if (only !== undefined) replacements.set(term, only);

      return candidates;
    });

    const corrected = corrections.flatMap(searchTokens);

    // Context may use unambiguous corrections, but exact-name and substring matching keep the original query.
    const interpreted = normalized.replace(
      /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu,
      (word) => replacements.get(word) ?? word,
    );

    const intent = searchIntent([...meaningfulTerms, ...corrected], interpreted);
    const webhook = searchWebhook(interpreted, intent.documentationRequested);

    const attendeeScheduling =
      !intent.documentationRequested &&
      !intent.excludedOperations.has("create") &&
      attendeeSchedulingRequest(interpreted);

    const invoiceCollection =
      (intent.operation === undefined || intent.operation === "read") &&
      intent.payment.kind === "unspecified" &&
      !intent.audience.communication &&
      !intent.documentationRequested &&
      invoiceCollectionRequest(interpreted);

    const nominal =
      intent.operation === undefined &&
      !intent.audience.communication &&
      !intent.documentationRequested &&
      intent.groups.length >= 3;

    const unresolved = meaningfulTerms.some(
      (term) =>
        !knownWords.has(term) &&
        !knownLanguageWord(term) &&
        !correctedWords.has(term) &&
        !intent.abbreviations.some((candidate) => candidate.short === term),
    );

    const weights = new Map<string, number>();

    for (const term of meaningfulTerms) weights.set(term, 1);

    for (const term of corrected) weights.set(term, Math.max(weights.get(term) ?? 0, 0.8));

    for (const abbreviation of intent.abbreviations)
      weights.set(abbreviation.full, Math.max(weights.get(abbreviation.full) ?? 0, 1));

    for (const term of intent.hints.flatMap(searchTokens))
      weights.set(term, Math.max(weights.get(term) ?? 0, 1));

    for (const term of intent.groups.flat())
      weights.set(term, Math.max(weights.get(term) ?? 0, 0.35));

    return score([...weights].map(([term, weight]) => ({ term, weight })))
      .flatMap((match) => {
        const document = match.value;
        const coverage = fragments.filter((term) => document.text.includes(term)).length;

        if (match.score === 0 && coverage === 0) return [];

        const originalMatch =
          coverage > 0 || meaningfulTerms.some((term) => document.tokens.has(term));

        const contactMatch =
          document.contact === "contact" ||
          (intent.contactConsolidation === "read" && document.contact === "person-record");

        if (!originalMatch && intent.contactConsolidation !== undefined && !contactMatch) return [];

        if (
          !originalMatch &&
          intent.payment.kind === "specified" &&
          !invoiceTerms.some((term) => document.tokens.has(term))
        )
          return [];

        // Scoped place hints must not retrieve generic readers through an inferred read verb alone.
        if (
          !originalMatch &&
          intent.nearbyTerms.length > 0 &&
          !intent.nearbyTerms.some((term) => document.tokens.has(term))
        )
          return [];

        // Approximate matches must not invent capabilities from corrected or expanded entity words alone.
        if (!originalMatch && (corrections.length > 0 || intent.abbreviations.length > 0)) {
          // Corrected nouns alone do not resolve an opaque action left elsewhere in the query.
          if (intent.operation === undefined && unresolved) return [];

          const rescheduleAlternative =
            intent.operation === "reschedule" &&
            (document.operation === "update" || document.operation === "reschedule") &&
            document.timeUpdate &&
            !intent.excludedOperations.has("update") &&
            !intent.excludedOperations.has("reschedule") &&
            intent.groups.some(
              (group) =>
                group.some((term) =>
                  ["calendar", "meeting", "appointment", "event"].includes(term),
                ) && group.some((term) => document.tokens.has(term)),
            );

          const invoiceAlternative =
            intent.operation === "read" &&
            document.operation === "read" &&
            !intent.excludedOperations.has("read") &&
            paymentFilterAlternative(intent.payment, document.payment, document.paymentFilters) &&
            intent.groups.some(
              (group) =>
                group.some((term) => invoiceTerms.includes(term)) &&
                group.some((term) => document.tokens.has(term)),
            );

          if (
            intent.operation !== undefined &&
            document.operation !== undefined &&
            intent.operation !== document.operation &&
            !rescheduleAlternative
          )
            return [];

          const evidence = intent.groups.filter(
            (group) =>
              group.some((term) => document.tokens.has(term)) ||
              (rescheduleAlternative && group.includes("reschedule")),
          ).length;

          if (evidence + Number(invoiceAlternative) < Math.min(2, meaningfulTerms.length))
            return [];
        }

        let operationScore = 0;

        if (intent.operation !== undefined && document.operation !== undefined) {
          // Fetching a representation may require an export, not a tool named read/get.
          const compatible =
            document.operation === intent.operation ||
            (intent.operation === "read" && document.operation === "export");

          operationScore = compatible ? 1 : -1;

          if (intent.operation === "reschedule" && document.operation === "update")
            operationScore = 0;
        }

        if (document.operation !== undefined && intent.excludedOperations.has(document.operation))
          operationScore = -2;

        const nameScore = intent.nameGroups.filter((group) =>
          group.some((term) => document.nameTokens.has(term)),
        ).length;

        let visibilityConflict = 0;
        let visibilityScore = 0;

        if (intent.audience.scope.kind === "specified") {
          const requested = intent.audience.scope.value;

          if (document.audience.excluded.has(requested)) visibilityConflict = -2;

          if (document.audience.scope.kind === "specified") {
            if (document.audience.scope.value !== requested)
              visibilityConflict = Math.min(visibilityConflict, -1);

            visibilityScore = Number(document.audience.scope.value === requested);
          }
        }

        if (
          document.audience.scope.kind === "specified" &&
          intent.audience.excluded.has(document.audience.scope.value)
        )
          visibilityConflict = -2;

        let intentCoverage = 0;

        if (
          nominal &&
          intent.groups.every((group) => group.some((term) => document.tokens.has(term)))
        ) {
          intentCoverage =
            1 +
            Number(
              intent.groups.every((group) =>
                group.some((term) => document.declaration.includes(` ${term} `)),
              ),
            );
        }

        let invoiceObjectScore = 0;

        if (invoiceCollection && document.invoiceObject === "item") invoiceObjectScore = 1;

        if (invoiceCollection && document.invoiceObject === "collection") invoiceObjectScore = 2;

        return [
          {
            tool: document.tool,
            exactName: Number(document.name === normalized),
            visibilityConflict,
            documentationScore:
              Number(document.documentationOnly) * (intent.documentationRequested ? 1 : -1),
            webhookScore: webhookPreference(webhook, document.webhook),
            contextSubjectScore: Number(
              intent.contactConsolidation !== undefined
                ? contactMatch
                : intent.prioritizeOperation &&
                    intent.subjectGroups.some((group) =>
                      group.some((term) => document.tokens.has(term)),
                    ),
            ),
            contextOperationScore: intent.prioritizeOperation ? operationScore : 0,
            paymentScore: paymentPreference(intent.payment, document.payment),
            visibilityScore,
            invoiceObjectScore,
            schedulingScore: schedulingPreference(attendeeScheduling, document.scheduling),
            intentCoverage,
            nameScore,
            operationScore,
            readNameScore: intent.readNameTerms.filter((term) => document.nameTokens.has(term))
              .length,
            readFallbackScore: Number(
              nameScore === 0 &&
                intent.readAlternatives.some((term) => document.nameTokens.has(term)),
            ),
            coverage,
            score: match.score,
          },
        ];
      })
      .sort(
        (a, b) =>
          b.exactName - a.exactName ||
          b.visibilityConflict - a.visibilityConflict ||
          b.documentationScore - a.documentationScore ||
          b.webhookScore - a.webhookScore ||
          b.contextSubjectScore - a.contextSubjectScore ||
          b.contextOperationScore - a.contextOperationScore ||
          b.paymentScore - a.paymentScore ||
          b.visibilityScore - a.visibilityScore ||
          b.invoiceObjectScore - a.invoiceObjectScore ||
          b.schedulingScore - a.schedulingScore ||
          b.intentCoverage - a.intentCoverage ||
          b.nameScore - a.nameScore ||
          b.operationScore - a.operationScore ||
          b.readNameScore - a.readNameScore ||
          b.readFallbackScore - a.readFallbackScore ||
          b.score - a.score ||
          b.coverage - a.coverage,
      )
      .map((match) => match.tool);
  };
}

/** The updater must advertise timing on its own calendar object, not in a later denial or input clause. */
function declaresCalendarTimeUpdate(description: string): boolean {
  const primary =
    description
      .normalize("NFKC")
      .toLowerCase()
      .split(/[.!?;\n]/u, 1)[0] ?? "";

  if (/\b(?:not|never|cannot|can't|without|except|excluding|read[ -]only)\b/u.test(primary))
    return false;

  const output =
    primary.split(/\b(?:using|from|based on|then|and (?:read|inspect|view|show))\b/u, 1)[0] ?? "";

  if (!/^\s*(?:update|edit|modify|change|set|configure|patch)\b/u.test(output)) return false;

  const tokens = searchTokens(output);
  const subject = searchTokens(output.split(/\b(?:for|with|including)\b/u, 1)[0] ?? "");

  return (
    subject.some((term) => ["calendar", "meeting", "appointment", "event"].includes(term)) &&
    tokens.some((term) => ["time", "date", "start", "end", "slot"].includes(term))
  );
}

function correctSpelling(
  term: string,
  vocabulary: ReadonlyMap<number, ReadonlySet<string>>,
): string[] {
  if (!canCorrectSpelling(term)) return [];

  const limit = 1;
  let best = limit + 1;
  let candidates: string[] = [];

  for (let length = term.length - limit; length <= term.length + limit; length += 1) {
    for (const candidate of vocabulary.get(length) ?? []) {
      const distance = editDistance(term, candidate, limit);

      if (distance > limit || distance > best) continue;

      if (distance < best) {
        best = distance;
        candidates = [];
      }

      candidates.push(candidate);
    }
  }

  // Ambiguous corrections do not get to add an arbitrary vocabulary-sized set of matches.
  return candidates.length <= 3 ? candidates.sort() : [];
}

/** Bounded optimal-string-alignment distance; adjacent transpositions count as one typo. */
function editDistance(left: string, right: string, limit: number): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  let beforePrevious = previous;

  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];

    for (let column = 1; column <= right.length; column += 1) {
      const deletion = previous[column];
      const insertion = current[column - 1];
      const substitution = previous[column - 1];

      if (deletion === undefined || insertion === undefined || substitution === undefined)
        throw new Error("Spelling distance row is incomplete.");

      let distance = Math.min(
        deletion + 1,
        insertion + 1,
        substitution + Number(left[row - 1] !== right[column - 1]),
      );

      if (
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      ) {
        const transposition = beforePrevious[column - 2];

        if (transposition === undefined)
          throw new Error("Spelling transposition row is incomplete.");

        distance = Math.min(distance, transposition + 1);
      }

      current.push(distance);
    }

    if (Math.min(...current) > limit) return limit + 1;

    beforePrevious = previous;
    previous = current;
  }

  return previous[right.length] ?? limit + 1;
}
