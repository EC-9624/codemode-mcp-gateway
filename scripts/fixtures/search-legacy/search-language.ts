import { searchVisibility } from "./search-visibility.ts";
import {
  invoiceTerms,
  paidTerms,
  unpaidTerms,
  paymentWords,
  searchPayment,
  type SearchPayment,
} from "./search-payment.ts";

export type SearchOperation = keyof typeof operationWords;

type SearchAbbreviation = { short: string; full: string };

export function searchTokens(text: string): string[] {
  const tokens =
    text
      .normalize("NFKC")
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
      .toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];

  return tokens.flatMap((token) => {
    const alias = pluralAlias(token);

    return alias === undefined ? [token] : [token, alias];
  });
}

/** Only whole tokens in an explicit deployment or software context acquire technical meanings. */
export function searchAbbreviations(tokens: readonly string[]): SearchAbbreviation[] {
  if (
    !tokens.some(
      (token) => token === "prod" || token === "deploy" || token === "fn" || token === "src",
    )
  )
    return [];

  const words = new Set(tokens.map((token) => pluralAlias(token) ?? token));
  const abbreviations: SearchAbbreviation[] = [];

  const deploymentContext = [
    "rollback",
    "rollout",
    "environment",
    "cluster",
    "infrastructure",
  ].some((word) => words.has(word));

  if (words.has("prod") && (deploymentContext || words.has("deploy") || words.has("deployment"))) {
    abbreviations.push({ short: "prod", full: "production" });
  }

  if (
    words.has("deploy") &&
    (deploymentContext || words.has("prod") || words.has("production") || words.has("staging"))
  ) {
    abbreviations.push({ short: "deploy", full: "deployment" });
  }

  const codeContext =
    ["repository", "repo", "symbol", "compiler", "compile", "module", "function"].some((word) =>
      words.has(word),
    ) ||
    (words.has("source") && words.has("code")) ||
    (words.has("fn") && words.has("src"));

  if (codeContext && words.has("fn")) abbreviations.push({ short: "fn", full: "function" });

  if (codeContext && words.has("src")) abbreviations.push({ short: "src", full: "source" });

  return abbreviations;
}

/** Keep literal evidence; expand names only using context from their owning public metadata. */
export function expandSearchAbbreviations(
  tokens: readonly string[],
  abbreviations: readonly SearchAbbreviation[],
) {
  if (abbreviations.length === 0) return tokens;

  return tokens.flatMap((token) => {
    const abbreviation = abbreviations.find((candidate) => candidate.short === token);

    return abbreviation === undefined ? [token] : [token, abbreviation.full];
  });
}

export const conversationalWords = new Set([
  "a",
  "an",
  "the",
  "i",
  "me",
  "my",
  "we",
  "our",
  "you",
  "your",
  "their",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "please",
  "can",
  "could",
  "would",
  "will",
  "want",
  "need",
  "to",
  "for",
  "of",
  "from",
  "with",
  "in",
  "on",
  "at",
  "and",
  "or",
  "but",
  "as",
  "by",
  "about",
  "is",
  "are",
  "be",
  "been",
  "was",
  "were",
  "do",
  "does",
  "did",
  "which",
  "what",
  "where",
  "when",
  "how",
  "who",
  "why",
]);

const operationWords = {
  read: [
    "read",
    "get",
    "fetch",
    "retrieve",
    "inspect",
    "view",
    "show",
    "list",
    "find",
    "search",
    "lookup",
    "locate",
    "query",
    "check",
    "review",
    "describe",
    "browse",
  ],
  create: ["create", "add", "insert", "register", "initiate"],
  update: ["update", "edit", "modify", "change", "set", "configure", "patch"],
  delete: ["delete", "erase", "remove", "destroy", "purge"],
  cancel: ["cancel", "abort", "terminate", "end", "stop"],
  pause: ["pause", "suspend", "hold", "disable"],
  resume: ["resume", "unpause", "continue", "enable"],
  restore: ["restore", "recover", "unarchive", "unhide", "reopen"],
  refund: ["refund", "reimburse"],
  invite: ["invite", "invitation", "join"],
  revoke: ["revoke", "invalidate"],
  rotate: ["rotate"],
  retry: ["retry", "replay", "resend"],
  reschedule: ["reschedule"],
  send: ["send", "post", "reply"],
  merge: ["merge", "combine", "consolidate"],
  export: ["export", "download"],
  publish: ["publish"],
  translate: ["translate"],
  unlock: ["unlock"],
  purchase: ["buy", "purchase", "book"],
} satisfies Record<string, readonly string[]>;

const operationByWord = new Map<string, SearchOperation>();

for (const operation of Object.keys(operationWords)) {
  if (!isOperation(operation)) continue;

  for (const word of operationWords[operation]) operationByWord.set(word, operation);
}

const entityGroups = [
  ["campaign", "promotion"],
  ["member", "teammate", "colleague"],
  ["meeting", "appointment"],
  ["page", "wiki", "article"],
  ["token", "credential", "secret", "key"],
  ["webhook", "callback"],
  ["invoice", "bill"],
  ["repository", "repo"],
  ["workspace", "team"],
  ["user", "person"],
  ["availability", "free", "busy"],
  ["note", "comment", "annotation"],
];

const entityByWord = new Map<string, readonly string[]>();

for (const group of entityGroups) {
  for (const word of group) entityByWord.set(word, group);
}

const automaticReplyGroups = {
  automatic: ["automatic", "automatically", "auto"],
  reply: ["reply", "response", "responder", "autoresponder", "answer"],
  mailbox: ["mailbox", "email", "mail", "inbox"],
  absence: ["vacation", "ooo", "absence", "away", "absent", "unavailable"],
};

const nearbyCafeWords = ["coffee", "cafe", "café", "cafés"];
const proximityWords = ["near", "nearby", "nearest", "closest"];

const automaticReplyByWord = new Map<string, readonly string[]>();

for (const group of Object.values(automaticReplyGroups)) {
  for (const word of group) automaticReplyByWord.set(word, group);
}

/** English retrieval hints, not an authority about permissions or executable capabilities. */
export function searchIntent(tokens: readonly string[], normalized: string) {
  const words = new Set(tokens.map((token) => pluralAlias(token) ?? token));
  const abbreviations = searchAbbreviations([...words]);
  const audience = searchVisibility(normalized);
  const accessPrevention = accessPreventionContext(normalized);
  const documentationRequested = requestsDocumentation(normalized);
  const hints: string[] = [];
  const excludedOperations = new Set<SearchOperation>();

  for (const match of normalized.matchAll(/\b(?:not|never|without|don['’]?t)\s+([a-z]+)/gu)) {
    const word = match[1];

    const excluded =
      word === undefined ? undefined : contextualOperation(word, normalized.slice(match.index));

    if (excluded !== undefined) excludedOperations.add(excluded);
  }

  let operation: SearchOperation | undefined;

  for (const word of words) {
    const candidate = contextualOperation(word, normalized);

    if (candidate === undefined || excludedOperations.has(candidate)) continue;

    if (operation === undefined || operation === "read") operation = candidate;
  }

  if (/\bmoney\s+back\b/u.test(normalized)) operation = "refund";

  if (/\blog\b.*\bout\b/u.test(normalized)) {
    operation = "revoke";
    hints.push("sessions");
  }

  if (
    /\bhold\s+off\b/u.test(normalized) ||
    (/\btemporarily\b|\bfor now\b/u.test(normalized) && words.has("stop"))
  )
    operation = "pause";

  if ((words.has("bring") && words.has("back")) || /\bback into use\b/u.test(normalized))
    operation = "restore";

  if (words.has("move") && (words.has("appointment") || words.has("meeting")))
    operation = "reschedule";

  if (
    words.has("replace") &&
    ["token", "credential", "secret", "key"].some((word) => words.has(word))
  )
    operation = "rotate";

  if ((words.has("stop") || words.has("end")) && words.has("session")) operation = "revoke";

  if (words.has("invitation")) operation = "invite";

  if (words.has("send") && words.has("again") && words.has("failed")) operation = "retry";

  if (words.has("plan") && operation === "cancel") hints.push("subscription");

  if (words.has("together") && /\bwhen\b/u.test(normalized)) hints.push("availability");

  const automaticReply = automaticReplyContext(words, normalized);

  if (automaticReply !== undefined) {
    const leading = searchTokens(normalized).find(
      (word) => !conversationalWords.has(word) && word !== "automatically",
    );

    const primary = leading === undefined ? undefined : wordOperation(leading);

    if (primary === "read") operation = "read";

    if (
      !excludedOperations.has("update") &&
      (["tell", "inform", "notify", "answer", "respond"].includes(leading ?? "") ||
        (primary === "send" && (automaticReply.recurring || automaticReply.absence)))
    )
      operation = "update";

    hints.push("automatic", "reply", "mailbox");

    if (automaticReply.absence) hints.push("vacation");
  }

  if (accessPrevention !== undefined && !excludedOperations.has("revoke")) operation = "revoke";

  let contactIntent = documentationRequested ? undefined : contactConsolidationContext(normalized);

  if (contactIntent !== undefined && excludedOperations.has(contactIntent))
    contactIntent = undefined;

  if (contactIntent !== undefined) {
    operation = contactIntent;
    hints.push("contact");
  }

  const payment: SearchPayment =
    !documentationRequested &&
    !audience.communication &&
    contactIntent === undefined &&
    !excludedOperations.has("read") &&
    (operation === undefined || operation === "read") &&
    paymentRequest(normalized)
      ? searchPayment(normalized)
      : { kind: "unspecified" };

  if (payment.kind === "specified") {
    operation = "read";

    if (payment.completion === "unpaid") hints.push("unpaid");

    if (payment.completion === "paid") hints.push("paid");

    if (payment.completion === "unpaid" && payment.deadline === "past") hints.push("overdue");
  }

  const nearbyCafe =
    !documentationRequested &&
    contactIntent === undefined &&
    !excludedOperations.has("read") &&
    payment.kind === "unspecified" &&
    (operation === undefined || operation === "read") &&
    nearbyCafeRequest(words, normalized);

  if (nearbyCafe) {
    operation = "read";
    hints.push("find", "café", "nearby");
  }

  if (
    operation !== undefined &&
    ![...words].some((word) => wordOperation(word) === operation) &&
    payment.kind !== "specified"
  )
    hints.push(operation);

  const groups = new Map<string, readonly string[]>();

  for (const word of [...words, ...hints.flatMap(searchTokens)]) {
    const alias = pluralAlias(word) ?? word;

    if (audience.scope.kind === "specified" || audience.excluded.size > 0) {
      if (["private", "internal", "staff", "public", "external"].includes(alias)) continue;

      if (alias === "only" && /\bstaff[-\s]+only\b/u.test(normalized)) continue;
    }

    const replyGroup = automaticReply === undefined ? undefined : automaticReplyByWord.get(alias);

    if (replyGroup !== undefined) {
      groups.set(`automatic-reply:${replyGroup[0]}`, replyGroup);
      continue;
    }

    if (accessPrevention?.scopeTerms.includes(alias)) {
      groups.set("access-scope", accessPrevention.scopeTerms);
      continue;
    }

    if (nearbyCafe && nearbyCafeWords.includes(alias)) {
      groups.set("nearby:cafe", nearbyCafeWords);
      continue;
    }

    if (nearbyCafe && (proximityWords.includes(alias) || alias === "close")) {
      // Spatial "close by" must not boost a tool named closeAccount.
      groups.set("nearby:proximity", proximityWords);
      continue;
    }

    if (
      payment.kind === "specified" &&
      (paidTerms.includes(alias) || unpaidTerms.includes(alias))
    ) {
      if (payment.completion === "paid") groups.set("payment:completion", paidTerms);

      if (payment.completion === "unpaid") groups.set("payment:completion", unpaidTerms);

      continue;
    }

    const baseOperation = wordOperation(alias);

    const groupOperation =
      accessPrevention !== undefined && isAccessPreventionVerb(alias)
        ? "revoke"
        : contextualOperation(alias, normalized);

    if (groupOperation !== undefined) {
      if (excludedOperations.has(groupOperation)) continue;

      const key = `operation:${groupOperation}`;

      if (baseOperation !== groupOperation) {
        let original: readonly string[] = [alias];

        if (alias.startsWith("remov")) original = ["remove"];

        if (baseOperation === "update" && groupOperation === "reschedule")
          original = operationWords.update;

        groups.set(key, [
          ...new Set([...(groups.get(key) ?? operationWords[groupOperation]), ...original]),
        ]);
      } else if (!groups.has(key)) {
        groups.set(key, operationWords[groupOperation]);
      }

      continue;
    }

    const abbreviation = abbreviations.find(
      (candidate) => candidate.short === alias || candidate.full === alias,
    );

    if (abbreviation !== undefined) {
      // Only context-qualified metadata gets full-concept name priority, not unrelated short-name fields.
      groups.set(abbreviation.full, [abbreviation.full]);
      continue;
    }

    const entities = entityByWord.get(alias);
    groups.set(entities?.[0] ?? alias, entities ?? [alias]);
  }

  if (audience.scope.kind === "specified") {
    const visibility = audience.scope.value;
    groups.set(
      `visibility:${visibility}`,
      visibility === "private" ? ["private", "internal", "staff"] : ["public", "external"],
    );
  }

  // Generic retrieval verbs are useful alone, but must not tie with specific entity matches.
  const nameGroups = [...groups].flatMap(([kind, terms]) =>
    kind === "operation:read" && groups.size > 1 ? [] : [terms],
  );

  const readNameTerms = [...words].filter((word) => wordOperation(word) === "read");

  // Incidental modifiers and action-like reply/response words must not displace operation evidence.
  const communicationSubjects = [...groups].flatMap(([kind, terms]) =>
    kind.startsWith("operation:") ||
    kind.startsWith("visibility:") ||
    !terms.some((term) => /^(?:note|comment|annotation|message|email)$/u.test(term))
      ? []
      : [terms],
  );

  let subjectGroups = communicationSubjects;

  if (payment.kind === "specified") subjectGroups = [invoiceTerms];

  if (accessPrevention !== undefined) subjectGroups = [accessPrevention.scopeTerms];

  return {
    groups: [...groups.values()],
    nameGroups,
    readNameTerms,
    subjectGroups,
    prioritizeOperation:
      audience.communication ||
      automaticReply !== undefined ||
      accessPrevention !== undefined ||
      contactIntent !== undefined ||
      payment.kind === "specified",
    readAlternatives: groups.get("operation:read") ?? [],
    hints,
    abbreviations,
    operation,
    excludedOperations,
    audience: {
      ...audience,
      communication: audience.communication || automaticReply !== undefined,
    },
    documentationRequested,
    nearbyTerms: nearbyCafe ? [...nearbyCafeWords, ...proximityWords] : [],
    payment,
    contactConsolidation: contactIntent,
  };
}

/** Subject evidence only: contact data may be described as address-book entries or person records. */
export function contactSubject(
  tokens: readonly string[],
): "contact" | "person-record" | "unrelated" {
  if (
    tokens.includes("contact") ||
    tokens.some((word, index) => word === "address" && tokens[index + 1] === "book")
  )
    return "contact";

  if (
    (tokens.includes("person") || tokens.includes("people")) &&
    (tokens.includes("record") || tokens.includes("entry"))
  )
    return "person-record";

  return "unrelated";
}

/** Making several duplicate contact records into one is consolidation, not detection or record creation. */
function contactConsolidationContext(source: string): "merge" | "read" | undefined {
  const clause =
    source
      .normalize("NFKC")
      .toLowerCase()
      .split(/[.!?;\n]|\b(?:but|and then|then)\b/u, 1)[0] ?? "";

  const target =
    /\b(?:into|to)\s+(?:one|(?:a\s+)?single)\s+(contact(?:\s+record)?|record|entry)\b/u.exec(
      clause,
    );

  const input = target === null ? clause : clause.slice(0, target.index);
  const tokens = searchTokens(input);
  const words = new Set(tokens.map((word) => pluralAlias(word) ?? word));
  const head = tokens.find((word) => !conversationalWords.has(word));

  if (head === undefined) return undefined;

  const leading = pluralAlias(head) ?? head;
  const primary = wordOperation(leading);
  const output = target?.[1];
  const subject = contactSubject(tokens);

  const typedContact =
    subject === "contact" ||
    (output?.startsWith("contact") === true && subject === "person-record");

  if (!typedContact) return undefined;

  const duplicateInput =
    /\bduplicat(?:e|ed|es)\s+(?:(?:existing|saved|known|customer|personal)\s+){0,3}(?:contacts?|address[\s_-]+book\s+(?:entries|records)|(?:person|people)\s+(?:records|entries))\b/u.exec(
      input,
    );

  if (duplicateInput !== null) {
    const before = searchTokens(input.slice(0, duplicateInput.index)).map(
      (word) => pluralAlias(word) ?? word,
    );

    if (
      ["invoice", "bill", "job", "task", "payment", "charge"].some((word) => before.includes(word))
    )
      return undefined;
  }

  if (primary === "read" && duplicateInput !== null) return "read";

  if (
    [
      "field",
      "column",
      "property",
      "value",
      "note",
      "comment",
      "report",
      "summary",
      "list",
      "table",
      "file",
      "copy",
      "clone",
      "template",
      "example",
      "sample",
    ].some((word) => words.has(word))
  )
    return undefined;

  if (primary === "merge") return "merge";

  if (
    !["make", "turn"].includes(leading) ||
    duplicateInput === null ||
    target === null ||
    words.has("new")
  )
    return undefined;

  const plural =
    tokens.some((word) => ["contacts", "records", "entries", "people"].includes(word)) ||
    ["two", "both", "multiple", "several"].some((word) => words.has(word));

  if (
    !plural ||
    /^\s+(?:copy|template|example|sample|report)\b/u.test(
      clause.slice(target.index + target[0].length),
    )
  )
    return undefined;

  return "merge";
}

function paymentRequest(source: string): boolean {
  const words = searchTokens(source).flatMap((word) =>
    conversationalWords.has(word) ? [] : [pluralAlias(word) ?? word],
  );

  const leading = words[0];

  if (leading === undefined) return false;

  return (
    wordOperation(leading) === "read" ||
    [...invoiceTerms, ...paidTerms, ...unpaidTerms, "overdue", "late"].includes(leading) ||
    /^not (?:yet )?(?:fully )?(?:paid|settled)\b/u.test(words.slice(0, 4).join(" "))
  );
}

/** Coffee describes a venue only in a supported spatial lookup, not every product or information request. */
function nearbyCafeRequest(words: ReadonlySet<string>, source: string): boolean {
  if (!nearbyCafeWords.some((word) => words.has(word))) return false;

  const text = source.normalize("NFKC").toLowerCase();

  if (!/\b(?:near|nearby|nearest|closest)\b|\bclose\s+(?:by|to)\b/u.test(text)) return false;

  for (const match of text.matchAll(
    /\b(?:not|without|no)\s+(?:(?:a|an|any|the)\s+)?([\p{L}\p{M}]+)/gu,
  )) {
    const captured = match[1];
    const word = captured === undefined ? undefined : (pluralAlias(captured) ?? captured);

    if (
      word !== undefined &&
      (nearbyCafeWords.includes(word) || proximityWords.includes(word) || word === "close")
    )
      return false;
  }

  // A landmark after "near" can itself be a history museum or commodity exchange.
  const topic = text.split(/\bnear\b|\bclose\s+to\b/u, 1)[0] ?? "";
  const topicWords = searchTokens(topic).map((word) => pluralAlias(word) ?? word);

  if (
    [
      "news",
      "article",
      "definition",
      "define",
      "etymology",
      "history",
      "recipe",
      "brew",
      "futures",
      "future",
      "commodity",
      "quote",
      "price",
      "inventory",
      "stock",
    ].some((word) => topicWords.includes(word))
  )
    return false;

  const leading = searchTokens(text).find((word) => !conversationalWords.has(word));

  if (leading === undefined) return false;

  return (
    wordOperation(leading) === "read" ||
    nearbyCafeWords.includes(leading) ||
    proximityWords.includes(leading) ||
    (leading === "close" && /\bclose\s+(?:by|to)\b/u.test(text)) ||
    (leading === "look" && /\blook\s+(?:up|for)\b/u.test(text))
  );
}

/** Only a leading access-prevention command supplies this permission hint; names alone do not identify people. */
function accessPreventionContext(source: string) {
  const text = source.normalize("NFKC").toLowerCase();

  const match =
    /\b(?:stops?|stopping|prevents?|preventing|blocks?|blocking|deny|denies|denying)\s+([^.!?;,:\n]{1,80}?)\s+(?:from\s+)?(access(?:ing)?|open(?:ing)?|read(?:ing)?|view(?:ing)?|enter(?:ing)?)\s+(?:to\s+)?(?:(?:a|an|the|this|that|these|those|shared|private|public|restricted|secure|confidential|project|workspace|their|my|our|his|her|its)\s+){0,5}(folders?|director(?:y|ies)|workspaces?|repositories|repository|repos?|projects?|documents?|files?)\b/u.exec(
      text,
    );

  if (match === null) return undefined;

  const prefix = searchTokens(text.slice(0, match.index));

  if (!prefix.every((word) => conversationalWords.has(word) || word === "help")) return undefined;

  const actor = match[1];
  const action = match[2];
  const resource = match[3];

  if (actor === undefined || action === undefined || resource === undefined) return undefined;

  const actorWords = searchTokens(actor).map((word) => pluralAlias(word) ?? word);

  const principal = [
    "user",
    "person",
    "people",
    "member",
    "collaborator",
    "teammate",
    "account",
    "operator",
    "principal",
    "reviewer",
    "contributor",
    "coworker",
    "them",
    "him",
    "her",
    "someone",
  ].some((word) => actorWords.includes(word));

  const processWords = [
    "process",
    "job",
    "task",
    "worker",
    "script",
    "service",
    "daemon",
    "scanner",
    "crawler",
    "pipeline",
    "indexer",
    "importer",
    "backup",
    "workflow",
  ];

  const head = actorWords.at(-1);

  if (
    actorWords.some((word) => processWords.includes(word)) &&
    (!principal || (head !== undefined && processWords.includes(head)))
  )
    return undefined;

  const remainder = text.slice(match.index + match[0].length, match.index + match[0].length + 180);

  const preserve =
    /\b(?:keep|leave)\b[^.!?;]{0,60}\b(?:files?|documents?|contents?|data)\b[^.!?;]{0,30}\b(?:alone|intact|untouched|unchanged|safe)\b/u.test(
      remainder,
    ) ||
    /\b(?:without|do not|don't|never)\s+(?:delet(?:e|ing)|eras(?:e|ing)|remov(?:e|ing)|chang(?:e|ing))\b[^.!?;]{0,50}\b(?:files?|documents?|contents?|data)\b/u.test(
      remainder,
    );

  if (!principal && !action.startsWith("access") && !preserve) return undefined;

  const scope = pluralAlias(resource) ?? resource;

  const scopeTerms =
    scope === "folder" || scope === "directory"
      ? ["folder", "directory"]
      : (entityByWord.get(scope) ?? [scope]);

  return { scopeTerms };
}

function isAccessPreventionVerb(word: string): boolean {
  return /^(?:stops?|stopping|prevents?|preventing|blocks?|blocking|deny|denies|denying)$/u.test(
    word,
  );
}

/** A standing mail rule needs explicit automation or an absence announcement triggered by incoming mail. */
function automaticReplyContext(words: ReadonlySet<string>, source: string) {
  const text = source
    .replace(/[-_]/gu, " ")
    .replace(/\b(?:not|without)\s+(?:a\s+)?manual(?:ly)?\b/gu, "");

  if (/\b(?:once|one\s+time|single|manual|manually)\b/u.test(text)) return undefined;

  const mail = ["email", "mail", "mailbox", "inbox"].some((word) => words.has(word));
  const outOfOffice = /\bout\s+of\s+office\b/u.test(text);
  const absence = outOfOffice || automaticReplyGroups.absence.some((word) => words.has(word));
  const reply = automaticReplyGroups.reply.some((word) => words.has(word));

  const automatic =
    ["auto", "automatic", "automatically", "autoresponder", "ooo", "vacation"].some((word) =>
      words.has(word),
    ) || outOfOffice;

  const recurring =
    /\b(?:whenever|each time|every time)\b[^.!?;]{0,100}\b(?:email|mail|mailbox|inbox)\b/u.test(
      text,
    ) || /\b(?:every|all|each)\s+(?:(?:new|incoming)\s+)?(?:emails?|messages?)\b/u.test(text);

  if (reply && automatic && (mail || words.has("ooo") || words.has("vacation") || outOfOffice))
    return { absence, recurring };

  if (
    mail &&
    absence &&
    recurring &&
    /\b(?:tell|inform|notify|answer|respond|reply|send)\b/u.test(text)
  )
    return { absence, recurring };

  return undefined;
}

/** Recognize a primary documentation result, not a name/namespace or an incidental mention. */
export function toolDocumentationOnly(description: string): boolean {
  const head = documentationHead(description);
  const leading = searchTokens(head)[0];

  if (leading === undefined) return false;

  return (
    (wordOperation(leading) === "read" || ["return", "provide", "open"].includes(leading)) &&
    documentationObject(head)
  );
}

function requestsDocumentation(source: string): boolean {
  const head = documentationHead(source).replace(
    /\b(?:not|without|no)\s+(?:(?:a|an|the|any)\s+)?(?:docs|documentation|guide|manual|tutorial|instructions|handbook|readme)\b/giu,
    "",
  );

  if (!documentationObject(head)) return false;

  const words = searchTokens(head).filter((word) => !conversationalWords.has(word));
  const leading = words[0];

  if (leading === undefined) return false;

  const operation = wordOperation(leading);

  if (operation === "read" || ["return", "provide", "open"].includes(leading)) return true;

  // Bare subject + guide requests are allowed; "run manual backup" is not a manual request.
  return (
    operation === undefined &&
    /\b(?:docs|documentation|guides?|manuals?|tutorials?|instructions|handbooks?|readme|help\s+text)\s*$/iu.test(
      head,
    )
  );
}

function documentationHead(source: string): string {
  return source.split(/[.!?\n]|\b(?:about|for|on|of|to)\b/iu, 1)[0] ?? "";
}

function documentationObject(head: string): boolean {
  return (
    /\b(?:docs|documentation|guides?|manuals?|tutorials?|instructions|handbooks?|readme|help\s+text)(?:\s+(?:text|content|pages?|sections?|chapters?|entries|examples?|files?|index))*\s*$/iu.test(
      head,
    ) &&
    !/\b(?:and|with|plus|alongside|including|metadata|permissions?|status|statistics|metrics|checksums?|identifiers?|records|data|results)\b/iu.test(
      head,
    )
  );
}

/** Prefer the description's leading operation over incidental verbs in later sentences or a misleading name. */
export function toolOperation(name: string, description: string): SearchOperation | undefined {
  const leading = searchTokens(description)[0];

  if (leading !== undefined && /^(?:cannot|not|never|no)$/u.test(leading)) return undefined;

  if (accessPreventionContext(description) !== undefined) return "revoke";

  const consolidation = contactConsolidationContext(description);

  if (consolidation !== undefined) return consolidation;

  const described = leading === undefined ? undefined : contextualOperation(leading, description);

  if (described !== undefined) return described;

  const actionName = name.split(".").at(-1) ?? name;

  return searchTokens(actionName)
    .map(wordOperation)
    .find((operation) => operation !== undefined);
}

export function knownLanguageWord(word: string) {
  return (
    operationByWord.has(word) ||
    entityByWord.has(word) ||
    automaticReplyByWord.has(word) ||
    [
      "replace",
      "move",
      "bring",
      "back",
      "together",
      "plan",
      "tell",
      "inform",
      "notify",
      "whenever",
      "every",
      "each",
      "respond",
    ].includes(word)
  );
}

/** Bind refinements to the action's own clause, not unrelated nouns in later or negated clauses. */
function contextualOperation(word: string, source: string): SearchOperation | undefined {
  const verb = pluralAlias(word) ?? word;
  const operation = wordOperation(verb);
  const writing = isWritingVerb(verb);

  if (
    !writing &&
    operation !== "update" &&
    (operation !== "delete" || !/^remov(?:e|ed|ing)$/u.test(verb))
  )
    return operation;

  const normalized = source.normalize("NFKC").toLowerCase();
  let start = 0;

  for (const match of normalized.matchAll(/[a-z]+/gu)) {
    if ((pluralAlias(match[0]) ?? match[0]) !== verb) continue;

    start = match.index;
    break;
  }

  const clause =
    normalized
      .slice(start)
      .split(
        /[.;!?\n]|\b(?:and then|then|afterwards|but|without|while|rather than|instead of)\b/u,
      )[0] ?? "";

  const words = new Set(searchTokens(clause).map((token) => pluralAlias(token) ?? token));

  if (operation === "update") {
    const calendar = words.has("meeting") || words.has("appointment") || words.has("calendar");
    const timing = ["time", "date", "start", "end", "slot"].some((token) => words.has(token));

    const broad = [
      "property",
      "field",
      "setting",
      "configuration",
      "including",
      "title",
      "description",
      "attendee",
      "location",
      "visibility",
    ].some((token) => words.has(token));

    return calendar && timing && !broad ? "reschedule" : operation;
  }

  const object = clause.split(/\b(?:from|to|for|on|in|at|with|by)\b/u)[0] ?? "";

  const objectWords = searchTokens(object)
    .map((token) => pluralAlias(token) ?? token)
    .filter((token) => !["now", "immediately", "permanently", "temporarily"].includes(token));

  const head = objectWords.at(-1);

  if (writing) {
    const prefix = normalized.slice(0, start);

    const imperative = searchTokens(prefix).every(
      (token) => conversationalWords.has(token) || token === "help",
    );

    if (!imperative && !/\b(?:how to|tools? to)\b/u.test(prefix)) return undefined;

    if (head === "reply" || head === "response")
      return objectWords.includes("draft") || objectWords.includes("unsent") ? "create" : "send";

    if (head !== undefined && ["note", "comment", "annotation", "entry"].includes(head))
      return objectWords.includes("existing") ? "update" : "create";

    if (head !== undefined && ["file", "document", "page"].includes(head)) {
      if (objectWords.includes("existing")) return "update";

      if (objectWords.includes("new") || objectWords.includes("draft")) return "create";
    }

    return undefined;
  }

  if (
    head !== undefined &&
    ["access", "permission", "privilege", "membership", "entitlement"].includes(head)
  )
    return "revoke";

  const principal = [
    "user",
    "person",
    "member",
    "collaborator",
    "teammate",
    "account",
    "operator",
    "principal",
    "reviewer",
  ].some((token) => objectWords.includes(token));

  const content = [
    "profile",
    "record",
    "file",
    "folder",
    "directory",
    "document",
    "log",
    "history",
    "report",
  ].some((token) => objectWords.includes(token));

  const scope = [
    "workspace",
    "team",
    "group",
    "folder",
    "directory",
    "project",
    "repository",
    "organization",
  ].some((token) => words.has(token));

  return principal && !content && scope && /\bfrom\b/u.test(clause) ? "revoke" : operation;
}

function wordOperation(word: string): SearchOperation | undefined {
  const direct = operationByWord.get(word);

  if (direct !== undefined) return direct;

  if (word.endsWith("ing"))
    return operationByWord.get(word.slice(0, -3)) ?? operationByWord.get(word.slice(0, -3) + "e");

  if (word.endsWith("ed"))
    return operationByWord.get(word.slice(0, -2)) ?? operationByWord.get(word.slice(0, -1));

  return undefined;
}

function isWritingVerb(word: string) {
  return /^(?:writ(?:e|ing)|leav(?:e|ing))$/u.test(word);
}

function isOperation(value: string): value is SearchOperation {
  return Object.hasOwn(operationWords, value);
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

export function pluralAlias(token: string): string | undefined {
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

export function canCorrectSpelling(word: string) {
  return (
    word.length >= 4 &&
    word.length <= 32 &&
    /^[a-z]+$/u.test(word) &&
    !pluralExceptions.has(word) &&
    !/(?:ss|us|is|ics)$/u.test(word) &&
    !knownLanguageWord(word) &&
    !isWritingVerb(word) &&
    !isAccessPreventionVerb(word) &&
    !nearbyCafeWords.includes(word) &&
    !proximityWords.includes(word) &&
    !["close", "look", "make", "turn"].includes(word) &&
    !paymentWords.includes(word) &&
    !["never", "without", "dont", "cant", "cannot"].includes(word)
  );
}
