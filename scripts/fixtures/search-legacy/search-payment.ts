type Completion = "paid" | "unpaid" | "unspecified";

type Deadline = "past" | "not-past" | "unspecified";

type PaymentFilters = "unspecified" | "completion" | "deadline" | "both";

type InvoiceObject = "unspecified" | "item" | "collection";

export type SearchPayment =
  | { readonly kind: "unspecified" }
  | { readonly kind: "ambiguous" }
  | ({ readonly kind: "specified" } & (
      | { readonly completion: "paid" | "unpaid"; readonly deadline: Deadline }
      | { readonly completion: "unspecified"; readonly deadline: "past" | "not-past" }
    ));

export const invoiceTerms: readonly string[] = ["invoice", "bill"];
export const paidTerms: readonly string[] = ["paid", "settled"];
export const unpaidTerms: readonly string[] = ["unpaid", "unsettled", "outstanding"];

export const paymentWords: readonly string[] = [
  ...invoiceTerms,
  ...paidTerms,
  ...unpaidTerms,
  "overdue",
  "late",
  "past",
  "deadline",
  "should",
  "ought",
  "haven",
  "hasn",
  "hadn",
  "havent",
  "hasnt",
  "hadnt",
  "isn",
  "aren",
  "wasn",
  "weren",
  "isnt",
  "arent",
  "wasnt",
  "werent",
];

const unspecified: SearchPayment = { kind: "unspecified" };
const ambiguous: SearchPayment = { kind: "ambiguous" };

/** Plural object requests can prefer invoice readers without treating every invoice mention as the object. */
export function invoiceCollectionRequest(source: string): boolean {
  return invoiceObject(source, true) === "collection";
}

export function toolInvoiceObject(description: string): InvoiceObject {
  return invoiceObject(description, false);
}

function invoiceObject(source: string, allowNominal: boolean): InvoiceObject {
  const text =
    source
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[-_]/gu, " ")
      .split(/[.!?;\n]/u, 1)[0] ?? "";

  const primary = allowNominal ? text.replace(/^\s*please\s+/u, "") : text;

  const match =
    /^\s*(?:(read|get|fetch|retrieve|inspect|view|show|list|find|search|query|lookup|locate|check|review|browse)\s+(?:(?:me|us)\s+)?)?(?:(?:a|an|the|all|current|existing|single|one|unpaid|paid|overdue|outstanding|unsettled|settled|customer|client|supplier|vendor|account|billing|my|our)\s+){0,6}(invoice|invoices|bill|bills)(?:\s+(record|records))?\b/u.exec(
      primary,
    );

  if (match === null || (!allowNominal && match[1] === undefined)) return "unspecified";

  const tail = primary.slice(match[0].length);

  if (
    /^\s+(?:and|or|plus|alongside|history|activities|activity|totals?|summar(?:y|ies)|counts?|statistics|metrics|payments?|profiles?|contacts?|templates?|examples?|schemas?|permissions?|filters?|status(?:es)?|due)\b/u.test(
      tail,
    )
  )
    return "unspecified";

  if (/\b(?:one|single)\b/u.test(match[0])) return "item";

  if (
    match[2] === "invoices" ||
    match[2] === "bills" ||
    match[3] === "records" ||
    match[1] === "list"
  )
    return "collection";

  return "item";
}

/** Completion and deadline are separate hints: not paid does not imply overdue. */
export function searchPayment(source: string): SearchPayment {
  // An including-example does not narrow the primary request to only future-due invoices.
  const text =
    source
      .normalize("NFKC")
      .toLowerCase()
      .replace(/’/gu, "'")
      .split(/\bincluding\b/u, 1)[0] ?? "";

  if (!/\b(?:invoices?|bills?)\b/u.test(text)) return unspecified;

  const financial = text.replace(/\b(?:paid|unpaid)\s+leave\b/gu, "");

  if (/\b(?:partially|partly)\s+(?:paid|settled)\b/u.test(financial)) return ambiguous;

  const withoutFutureNegation = financial.replace(
    /\b(?:not\s+(?:yet\s+)?(?:overdue|late)|not\s+past\s+due|not\s+yet\s+due)\b/gu,
    "",
  );

  const notPast =
    withoutFutureNegation !== financial ||
    /\bdue\s+(?:tomorrow|next\s+(?:week|month|year))\b/u.test(financial);

  const withoutInverse = withoutFutureNegation.replace(
    /\b(?:not|never)\s+(?:yet\s+)?(?:unpaid|unsettled)\b/gu,
    "",
  );

  const withoutExpectation = withoutInverse.replace(
    /\b(?:should|ought to|was supposed to|were supposed to)\s+have\s+been\s+(?:paid|settled)\b/gu,
    "",
  );

  const expected = withoutExpectation !== withoutInverse;

  const withoutNegatedCompletion = withoutExpectation.replace(
    /\b(?:(?:have|has|had|is|are|was|were)\s+not|(?:haven|hasn|hadn|isn|aren|wasn|weren)'?t|not|never)\s+(?:yet\s+)?(?:been\s+)?(?:fully\s+)?(?:paid|settled)\b/gu,
    "",
  );

  const unpaid =
    withoutNegatedCompletion !== withoutExpectation ||
    /\b(?:unpaid|unsettled|outstanding)\b/u.test(withoutNegatedCompletion) ||
    (expected &&
      /\bbut\s+(?:still\s+)?(?:(?:haven|hasn|hadn|isn|aren|wasn|weren)'?t|(?:have|has|had|is|are|was|were)\s+not)\b/u.test(
        financial,
      ));

  const withoutPotentialCompletion = withoutNegatedCompletion.replace(
    /\b(?:can|could|may|might|will|would|must|should|cannot|can't|couldn't|won't|wouldn't|shouldn't|mustn't)\s+(?:have\s+)?(?:be|been)\s+(?:fully\s+)?(?:paid|settled)\b/gu,
    "",
  );

  const paid = /\b(?:paid|settled)\b/u.test(withoutPotentialCompletion);

  const overdue =
    /\b(?:overdue|past\s+due)\b/u.test(withoutFutureNegation) ||
    /\blate\s+(?:(?:unpaid|unsettled|outstanding|customer|supplier|current)\s+){0,3}(?:invoices?|bills?)\b/u.test(
      withoutFutureNegation,
    );

  if (paid && (unpaid || overdue)) return ambiguous;

  const potentialOnly = withoutPotentialCompletion !== withoutNegatedCompletion && !paid && !unpaid;

  const past =
    overdue ||
    (!potentialOnly &&
      /\b(?:past|after|beyond)\s+(?:(?:the|their|its|a)\s+)?(?:due\s+date|payment\s+deadline)\b/u.test(
        withoutFutureNegation,
      )) ||
    /\b(?:due\s+date|payment\s+deadline)\s+(?:(?:has|have|had)\s+)?(?:already\s+)?passed\b/u.test(
      withoutFutureNegation,
    ) ||
    (paid &&
      /\b(?:(?:paid|settled)\s+late|late\s+(?:paid|settled))\b/u.test(withoutFutureNegation)) ||
    (expected && unpaid && /\b(?:by\s+now|already|yesterday)\b/u.test(financial));

  if (past && notPast) return ambiguous;

  let completion: Completion = "unspecified";

  if (unpaid || overdue) completion = "unpaid";

  if (paid) completion = "paid";

  let deadline: Deadline = "unspecified";

  if (past) deadline = "past";

  if (notPast) deadline = "not-past";

  if (completion === "unspecified") {
    if (deadline !== "unspecified") return { kind: "specified", completion, deadline };

    return withoutInverse !== withoutFutureNegation ? ambiguous : unspecified;
  }

  return { kind: "specified", completion, deadline };
}

/** Primary descriptions declare filters; a name or an incidental/denied capability does not. */
export function toolPayment(description: string): SearchPayment {
  const primary =
    description.split(
      /[.!?;\n]|\b(?:about|mentioning|references? to|links? to|including|instructions|cannot|can't|does not|do not|but)\b/iu,
      1,
    )[0] ?? "";

  if (
    /^\s*(?:not|never|no|cannot|can't|do not)\b/iu.test(primary) ||
    /\b(?:documentation|docs|guides?|manuals?|tutorials?|handbooks?|readme|help\s+text)\b/iu.test(
      primary,
    )
  )
    return unspecified;

  return searchPayment(primary);
}

/** Only filters advertised on the primary invoice output supply compatibility evidence. */
export function toolPaymentFilters(description: string): PaymentFilters {
  const primary =
    description
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[-_]/gu, " ")
      .split(/[.!?;\n]/u, 1)[0] ?? "";

  if (
    /\b(?:not|no|never|cannot|can't|without|except|excluding|instructions|documentation|guide|tutorial|history|archive|examples?|names?|links?|references?)\b/u.test(
      primary,
    )
  )
    return "unspecified";

  const match =
    /^\s*(?:query|read|get|fetch|retrieve|inspect|view|show|list|find|search|lookup|filter)\s+(?:(?:current|all|customer|supplier|the|existing|open|paid|unpaid|overdue|outstanding|settled|unsettled)\s+){0,4}(?:invoices?|bills?)(?:\s+records)?\s+(?:using|with|by)\s+([^.!?;]{1,160}?)\bfilters?\s*$/u.exec(
      primary,
    );

  const fields = match?.[1];

  if (fields === undefined) return "unspecified";

  const completion = /\b(?:payment|completion)\s+status\b/u.test(fields);
  const deadline = /\b(?:due\s+date|payment\s+deadline)\b/u.test(fields);

  if (completion && deadline) return "both";

  if (completion) return "completion";

  if (deadline) return "deadline";

  return "unspecified";
}

/** A generic reader must advertise every requested state axis and cannot have a conflicting fixed scope. */
export function paymentFilterAlternative(
  request: SearchPayment,
  declared: SearchPayment,
  filters: PaymentFilters,
): boolean {
  if (
    request.kind !== "specified" ||
    declared.kind === "ambiguous" ||
    paymentPreference(request, declared) < 0
  )
    return false;

  if (request.completion !== "unspecified" && filters !== "completion" && filters !== "both")
    return false;

  if (request.deadline !== "unspecified" && filters !== "deadline" && filters !== "both")
    return false;

  return true;
}

/** Prefer exact advertised filters, retain partial matches, and never equate opposite states. */
export function paymentPreference(request: SearchPayment, declared: SearchPayment): number {
  if (request.kind !== "specified" || declared.kind !== "specified") return 0;

  if (
    request.completion !== "unspecified" &&
    declared.completion !== "unspecified" &&
    request.completion !== declared.completion
  )
    return -2;

  if (
    request.deadline !== "unspecified" &&
    declared.deadline !== "unspecified" &&
    request.deadline !== declared.deadline
  )
    return -2;

  const matches =
    Number(request.completion !== "unspecified" && request.completion === declared.completion) +
    Number(request.deadline !== "unspecified" && request.deadline === declared.deadline);

  if (matches === 0) return 0;

  const requested =
    Number(request.completion !== "unspecified") + Number(request.deadline !== "unspecified");

  const narrower =
    (request.completion === "unspecified" && declared.completion !== "unspecified") ||
    (request.deadline === "unspecified" && declared.deadline !== "unspecified");

  return matches === requested && !narrower ? 2 : 1;
}
