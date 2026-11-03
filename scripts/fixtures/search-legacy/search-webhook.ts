import { conversationalWords, searchTokens, toolOperation } from "./search-language.ts";

type WebhookMode = "read" | "configure" | "unspecified";

type WebhookPurpose =
  | { readonly kind: "unspecified" }
  | {
      readonly kind: "specified";
      readonly purpose: "subscription" | "history";
      readonly mode: WebhookMode;
    };

const unspecified: WebhookPurpose = { kind: "unspecified" };

/** Purpose hints only: a scoped nominal webhook request need not imply creation. */
export function searchWebhook(source: string, documentationRequested: boolean): WebhookPurpose {
  return documentationRequested ? unspecified : webhookPurpose(source, false);
}

/** A primary declaration, not a namespace or incidental registration mention, supplies tool purpose. */
export function toolWebhook(description: string): WebhookPurpose {
  return webhookPurpose(description, true);
}

export function webhookPreference(request: WebhookPurpose, declared: WebhookPurpose): number {
  if (request.kind !== "specified" || declared.kind !== "specified") return 0;

  // A related audit/subscription reader remains a useful fallback ahead of unrelated metadata.
  if (request.purpose !== declared.purpose) return 1;

  if (request.mode === "unspecified" || declared.mode === "unspecified") return 2;

  return request.mode === declared.mode ? 3 : 1;
}

function webhookPurpose(source: string, declaration: boolean): WebhookPurpose {
  const text = source.normalize("NFKC").toLowerCase();

  const clause =
    text.split(/[;\n]|\.(?:\s|$)|\b(?:but|cannot|can't|does not|do not|without)\b/u, 1)[0] ?? "";

  const tokens = searchTokens(clause);

  const remote =
    tokens.includes("webhook") ||
    (tokens.includes("callback") &&
      tokens.some((word) => ["http", "https", "url", "endpoint"].includes(word)));

  if (!remote) return unspecified;

  const head = clause.split(/\b(?:for|about|of|including|when|whenever|that)\b/u, 1)[0] ?? "";
  const words = searchTokens(head).filter((word) => !conversationalWords.has(word));
  const leading = words[0];

  if (leading === undefined || ["not", "never", "no"].includes(leading)) return unspecified;

  if (
    words.some((word) =>
      ["instructions", "documentation", "guide", "tutorial", "manual"].includes(word),
    )
  )
    return unspecified;

  const operation = toolOperation("", words.join(" "));
  let mode: WebhookMode = "unspecified";

  if (operation === "read") mode = "read";

  if (operation === "create" || operation === "update" || ["subscribe", "listen"].includes(leading))
    mode = "configure";

  // Delivery retry, deletion, and other explicit actions retain their existing operation policy.
  if (operation !== undefined && mode === "unspecified") return unspecified;

  if (words.some((word) => ["history", "audit", "activity", "log"].includes(word))) {
    if (mode === "configure") return unspecified;

    return { kind: "specified", purpose: "history", mode: "read" };
  }

  if (
    words.some((word) =>
      ["delivery", "deliveries", "failed", "failure", "retry", "status"].includes(word),
    )
  )
    return unspecified;

  const configuration = words.some((word) =>
    ["subscription", "configuration", "settings", "setting", "registration", "endpoint"].includes(
      word,
    ),
  );

  const scoped = words.some((word) =>
    [
      "workspace",
      "project",
      "dataset",
      "table",
      "record",
      "row",
      "item",
      "event",
      "change",
    ].includes(word),
  );

  if (mode === "configure" || configuration || (!declaration && scoped)) {
    return { kind: "specified", purpose: "subscription", mode };
  }

  return unspecified;
}
