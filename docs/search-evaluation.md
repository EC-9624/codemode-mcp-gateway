# Tool search and offline evaluation

> **Archived study.** This document's commands and results are historical. The
> synthetic runner moved to `scripts/studies/search/search-evaluation.ts`; its
> judgments and thresholds are unchanged. `bun run eval:search` now runs the
> [current real-metadata BM25 comparison](search-benchmarks.md), not this suite.

**Current production policy:** generic BM25 over runtime MCP metadata now lives in
[`packages/mcp`](../packages/mcp/README.md#discovery-and-limits). Domain-specific
rules below have been superseded; their implementation and unchanged tests are
retained in `scripts/fixtures/search-legacy/`. Reported measurements below describe
the earlier implementations, not the replacement. Synthetic quality gates may fail
under the new policy; judgments and thresholds have not been rewritten to hide that.

The synthetic suites below are now inspected regression evidence, not independent
real-world accuracy estimates. See the [real-metadata comparison](search-comparison.md)
for a frozen gateway/Pi/OpenCode-style pilot on unfamiliar upstream tool metadata.
That pilot reports generalization failures and does not change production ranking.

## Run

```sh
bun run eval:search
bun run eval:search:stress
bun run bench:search
```

This deterministic local evaluation imports the public `ToolCatalog` API. It
does not invoke tools, connect to providers, use model judges, or require API keys.
It emits JSON with aggregate metrics, both top-five rankings for every query,
and the names of queries whose NDCG regressed. Nonzero exit means a quality gate
or metric sanity check failed.

- Runner: `scripts/search-evaluation.ts`.
- Fixed corpus and explicit relevance judgments: `scripts/fixtures/search-corpus.ts`.
- Supplementary plural/negative validation: `scripts/fixtures/search-validation.ts`.
- Scale benchmark: `scripts/search-benchmark.ts`.
- Current contract tests: `packages/mcp/tests/discovery.test.ts` and `catalog.test.ts`.
- Current implementation: `packages/mcp/src/bm25.ts` owns corpus statistics and
  scoring; `search.ts` indexes generic metadata; `discovery.ts` owns paging/previews.
  These are internal modules, not additional public exports.

The evaluation is separate from `bun run check`; run both when changing search.
To retain a comparison, redirect stdout to a JSON file outside the checkout.

For the larger 25-family/125-query diagnostic suite, including natural paraphrases,
competing tools, unsupported requests, and bounded capacity tests, see
[search stress tests](search-stress.md). Its substantially lower accuracy results
show why the original small corpus's scores are not general accuracy estimates.

## Historical ranking and measurements

Each catalog builds an immutable search index over its snapshotted names and full
descriptions, never schemas or executable/private fields. Search is metadata-only.
Names and descriptions contribute tokens to the same document, with camel-case
and acronym boundaries split before lowercasing, Unicode NFKC normalization, and
punctuation separating words. Query text is lowercased before tokenization to keep
query casing irrelevant. Duplicate query tokens do not increase their weight.
Context-qualified `prod`/`deploy` and `fn`/`src` tokens gain their full forms in
queries and eligible public metadata without changing returned descriptions or
conflating production with staging. See the [technical-abbreviation update](search-stress.md#technical-abbreviation-follow-up)
for qualification rules, negative cases, and paired results.
The current ranker also uses meaningful name-token groups, limited English retrieval
hints, and bounded spelling recovery, described in [the accuracy update](search-stress.md#accuracy-improvement-follow-up).

Tokenization adds limited English plural aliases **alongside the original tokens**:
regular `-s`, consonant `-ies` to `-y`, and selected `-es` forms (`boxes`, `classes`,
`watches`). This lets `invoices` match `invoice` and `deliveries` match `delivery`
while retaining additional exact-plural evidence. Aliases contribute to document
length and frequency like other indexed tokens; duplicate query aliases count once.
Only ASCII letter-only tokens qualify; words shorter than four characters,
ambiguous `-ss`/`-us`/`-is`/`-ics` endings, and listed exceptions such as
`news`, `series`, and `species` are excluded. The original names and exact-name preference do
not change. This is a bounded heuristic, not a dictionary, language detector, or
general stemmer: irregular plurals and ambiguous words/identifiers remain limitations.

For a token `t`, a document `d`, and `N` documents:

```text
idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))
BM25(d, q) = sum over distinct query tokens t:
  weight(t) * idf(t) * tf(t, d) * (k1 + 1)
  / (tf(t, d) + k1 * (1 - b + b * length(d) / averageLength))

k1 = 1.2
b = 0.75
```

Frequency saturation limits the value of repetition; length normalization reduces
the advantage of verbose descriptions containing incidental keywords. Smoothed
positive IDF emphasizes rarer terms without giving common terms negative weights.
Corpus statistics are computed once per catalog revision, not per query. Search
scans the indexed documents; it is not an inverted-index or semantic search engine.

This is **name-aware BM25**, not a pure BM25 ordering. Sort by:

1. Case-insensitive exact full name.
2. Audience conflict: explicitly conflicting or excluded communication audiences
   lose priority; an unspecified audience is not treated as an affirmative match.
3. Explicit documentation-result preference: documentation-only retrieval loses
   priority for data/action requests and gains it for explicit documentation requests.
   Unknown output kinds are not asserted to be live-data producers.
4. Recognized webhook purpose: subscription/configuration versus history, with
   primary read/configuration agreement inside the requested purpose. Related
   webhook purposes remain useful fallbacks ahead of unclassified tools. Scoped
   nominal webhook queries do not thereby become create requests.
5. Subject evidence in scoped communication, access-prevention, invoice-state, or
   contact-consolidation queries.
   Communication uses explicit note/comment/annotation/message/email groups;
   access prevention uses the recognized resource; invoice state uses invoice/bill
   evidence. Contact mutation uses explicit contact/address-book evidence, while
   a detection read can also use broader person-record evidence. This is a boolean tie-breaker,
   not a count of arbitrary topic words; action-like reply/response terms do not qualify.
6. Primary-operation agreement in those scoped queries, so history readers do not
   outrank creators and unrelated cancellation/deletion does not win a permission
   request merely through a stronger name. Contact consolidation similarly keeps
   duplicate detection, merging, creation, and deletion distinct.
7. Payment-filter compatibility for recognized invoice/bill retrieval: exact
   advertised completion/deadline scopes, partial/narrower scopes, unknown scopes,
   then conflicting paid/unpaid or past/not-past scopes. This is a ranking hint,
   not a guarantee of filtering capability.
8. Positive support for an explicitly requested communication audience.
9. Primary invoice-object granularity for recognized neutral plural/list invoice
   requests: collection readers, single-item fallback readers, then unclassified
   or related output. Payment-state, mutation, communication, documentation, and
   mixed-object requests do not acquire this preference.
10. Complete concept coverage for nominal requests with at least three distinct
    groups: primary description declaration first, complete public metadata second,
    partial coverage last. Recognized operation, communication, and documentation
    requests do not use this preference; short entity/object queries retain name policy.
11. Meaningful whole-token name groups, including limited related-word alternatives.
    Conversational filler does not count as a substring name boost. Plural/related
    forms share one group rather than counting as extra independent name evidence.
    Generic retrieval alternatives are excluded when other query groups exist.
12. Recognized primary-operation agreement, with explicitly negated operations penalized.
    For ranking, read/export are compatible when the request is generic retrieval.
13. Literal retrieval-name matches, then related read-name fallback only for tools
    with no specific name match. Neither can override specific entity-name evidence.
14. Weighted BM25 score (original tokens and qualified full-form abbreviations 1, typo corrections 0.8, related alternatives
    0.35; inferred phrase hints 1). Duplicate terms keep their maximum weight.
15. Distinct raw substring matches in the combined name and description.
16. Catalog insertion order for remaining ties.

Scoped imperative `write`/`leave` requests distinguish note creation, existing-comment
edits, reply sends, and explicit reply drafts. Audience hints distinguish private
notes from public replies, but do not infer permissions or prove capability. Mixed
public/private requests remain ambiguous. Only unique spelling corrections feed
the interpreted context; exact-name and substring matching retain the original query.
See the [visibility follow-up](search-stress.md#write-and-communication-visibility-follow-up)
for paired results and limits.

Documentation classification requires a retrieval-like leading description verb
and a direct documentation object before topic clauses. It does not use namespace
names, incidental mentions, mixed results, or documentation-file permissions as
evidence of documentation-only output. Explicit instruction requests can have a
mutation as their topic without becoming mutation requests; edits to guide pages
are not documentation retrieval. These bounded rules do not prove capabilities.

Scoped standing-mail requests add automatic-reply/mailbox hints and related-word
groups; they do not globally equate every response with a reply or every OOO status
with mail. Recurring absence announcements may imply configuring a rule, while
primary reads and explicit one-off/manual sends remain distinct. See the
[remaining-failure follow-up](search-stress.md#standing-mail-responder-follow-up)
for inspected failures, development guards, and paired results.

Leading stop/prevent/block/deny access commands require an access action and resource,
plus principal-role, explicit-access, or bounded content-preservation evidence. Known
process actors retain cancellation behavior. Folder/directory groups apply only to
that recognized context; ordinary identity-directory queries are not reinterpreted
as filesystem access. Read requests, negated prefixes, and instructional topics do
not acquire the new mutation hint. These rules do not identify people or authorize
revocation; see the [access-prevention follow-up](search-stress.md#scoped-access-prevention-follow-up).

Coffee/café and proximity alternatives are scoped to physical nearby-place queries.
They add lookup hints without globally folding accents or indexing café metadata as
coffee. New alias-only matches require café/proximity evidence, so generic read
expansion alone cannot retrieve unrelated readers. Literal/substrings are preserved.
See the [nearby-place follow-up](search-stress.md#contextual-nearby-place-follow-up) for
the rejected broad variant, paired rankings, and additional fallback noise.

Invoice completion and deadline are separate axes. Not paid does not imply overdue,
and paid-after-deadline receipts are not currently unpaid bills. Recognized retrieval
requests preserve paid/unpaid direction, normalize plural object heads, and combine
negated completion with explicit past-deadline cues. Ambiguous/partial completion
is left unclassified rather than forced into paid. Future payment possibilities do
not establish completion. Alias-only payment matches require invoice/bill evidence;
literal matches remain eligible. See the [payment follow-up](search-stress.md#payment-completion-and-deadline-follow-up)
for the incomplete first attempt, the six-file manifest, and paired results.

Qualified make/turn requests for several duplicate contact records into one can
infer merge intent. Explicit detection reads remain reads even when consolidation
is mentioned as a possible later action. Reports, copies, templates, field-level
updates, negated commands, and incidental contact details in another object lookup
do not acquire that interpretation. This is scoped metadata evidence, not identity
resolution, duplicate detection, permission to merge, or a data-retention guarantee.
See the [contact-consolidation follow-up](search-stress.md#contact-consolidation-follow-up)
for paired results and limitations.

Webhook purpose comes from primary descriptive text, not names or incidental setup
words inside an activity description. Query primary reads and history objects stay
read/history requests even when later clauses mention registering or configuring.
Scoped nominal webhook requests prefer subscription/configuration over audit tools
without injecting create/read aliases; bare webhook mentions do not acquire that
preference. Callback wording additionally needs HTTP/URL/endpoint evidence.
Delivery retry, deletion, and explicit documentation requests retain existing
policies. See the [webhook follow-up](search-stress.md#webhook-purpose-follow-up) for
paired rankings, unchanged alternative recall, and limitations.

Approximate-only rescheduling candidates can include a generic calendar updater
when its primary description advertises editing time/date/start/end/slot fields on
its own calendar object, and it shares a calendar subject with the query. That
positive declaration supplies action evidence toward the existing multi-concept
eligibility check, not a blanket reschedule/update alias. Explicit exclusions and
denied/read-only timing remain ineligible through this exception; timing in inputs,
read clauses, or subsequent sentences does not establish compatibility. Ranking,
spelling distance, and original literal/substring eligibility are unchanged. See
the [time-update recovery follow-up](search-stress.md#calendar-time-update-typo-recovery)
for new development guards, paired alternative recall, and candidate-noise results.

Approximate-only invoice-state retrieval can also recover a generic reader that
advertises the requested payment-status/completion and/or due-date/deadline filters
on its primary invoice output. A matching invoice/bill group remains necessary;
an update endpoint, exposed status/date fields, filter examples/names, a conflicting
declared state, or incomplete required filter axes do not establish compatibility.
This contributes one independent filter-evidence concept without lowering the
general threshold or changing spelling, aliases, weights, or ranking. Previously
eligible opposite-state results remain subject to the existing state preference,
not removed by this exception. See the
[invoice-filter recovery follow-up](search-stress.md#generic-invoice-reader-typo-recovery)
for results and conservative syntax limits.

For neutral plural/list invoice queries, primary descriptive output can outweigh
generic customer/profile/payment name overlap. Invoice collections rank before
single-invoice readers, which remain useful fallbacks ahead of related output.
Incidental invoice links, totals, history, fields, templates, and mixed objects do
not establish whole-invoice output. This does not add aliases or change eligibility,
prove filter support, or replace explicit payment-state/single-record policies.
See the [invoice-object follow-up](search-stress.md#invoice-object-secondary-ranking)
for the three changed fixed queries and an unresolved broader development example.

Raw substring matches remain eligible even without an exact token match, retaining
partial-name, partial-description, and punctuation searches. Empty/tokenless
catalogs are supported. `search()` returns all matching full metadata; discovery
still previews/paginates those results and exact-name `describe()` is unchanged.
The gateway filters the combined catalog's ranked results by server before paging;
it does not recalculate IDF separately for the selected server.

No general stemming, unrestricted synonym expansion, language-specific segmentation,
embeddings, or relevance feedback are provided. The bounded English alias/typo rules
are not a semantic model. `invoice` and `invoices` still retain
distinct exact-token statistics in addition to their shared alias. Search rankings
can change when the catalog's contents or descriptions change. Name coverage still
outranks BM25: a customer-profile action can still rank above an invoice alternative for
`customer invoices`, even though the profile is judged irrelevant to this task.

## Dataset and metrics

The synthetic-v1 corpus contains **43 tools and 38 queries**: 36 answerable queries
and two no-answer host queries, including a blank query. It covers billing,
workspace documents, webhook operations, development, messaging, calendar,
infrastructure, and identity. Cases include mixed case, identifier separators,
acronyms, Unicode, partial matches, and verbose tools that mention but cannot
perform the requested operation. Tools that only refer to an operation are not
necessarily relevant to performing it.

Judgments are fixed: **2** means directly relevant, **1** a useful alternative,
and unlisted tools are irrelevant. Review judgments before tuning ranking. These
are hand-authored synthetic examples, not held-out provider data or evidence of
real-agent success. Do not treat the results as a universal quality guarantee.

A separate **8-tool, 13-query** synthetic validation corpus covers policy,
repository, message, box, and category plurals, plus false-alias risks such as
`news`/`new`, `analysis`/`analysi`, and identifier suffixes. It has separate IDF
statistics, keeping the original 43-tool comparison unchanged. These additional
cases were authored during this investigation, not collected as an untouched
held-out dataset. Genuine provider/traffic validation is still needed.

- **MRR@5:** reciprocal rank of the first relevant result; zero if none occurs in
  the first five. Both relevance grades count as a hit.
- **NDCG@5:** discounted gain with `2^grade - 1`, normalized by the ideal ranking.
- **Recall@5:** relevant tools in the first five divided by all labeled relevant
  tools, not by five.
- **No-answer correctness:** evaluated separately; negatives are excluded from
  the averaged relevance metrics.
- **Family-weighted metrics:** average query metrics within each intent family,
  then average families equally. `customer invoices` and its repeated/case variant
  share one family, yielding 35 answerable families rather than 36 independent
  intents. The report retains the ordinary per-query aggregates for comparison.

The runner checks hand-calculated perfect/displaced rankings and the top-five
cutoff before evaluating. It also validates unique corpus names and judgment
references. The baseline freezes the previous case-insensitive substring ranker
independently of the new tokenizer. A separate summary for queries the baseline
already matched prevents newly tokenized matches from hiding ranking tradeoffs.

Gates require overall NDCG@5 to improve by more than 0.02, overall MRR@5 and
Recall@5 not to regress, NDCG@5 on already-matched queries to improve, and all
negative queries to remain empty. **Every answerable query in both datasets must
also preserve baseline NDCG@5 and Recall@5**, preventing an aggregate improvement
from hiding the previously observed individual regressions.

## Recorded result

Local run on Bun 1.4.3, 2026-10-30:
The table records the earlier plural-alias stage. After the accuracy follow-up,
original-corpus NDCG@5 is **0.9784**, MRR@5 **0.9861**, and Recall@5 **1.0000**;
all original per-query gates and both no-answer cases still pass. The broader
validation results and regressions are reported separately in the stress guide.

| Metric                    | Previous substring ranker | BM25 before aliases | BM25 with aliases |
| ------------------------- | ------------------------- | ------------------- | ----------------- |
| MRR@5                     | 0.8333                    | 0.9861              | 0.9861            |
| NDCG@5                    | 0.8233                    | 0.9656              | 0.9757            |
| Recall@5                  | 0.8750                    | 0.9676              | 1.0000            |
| No-answer queries correct | 2/2                       | 2/2                 | 2/2               |

The three earlier per-query NDCG regressions are resolved without changing their
judgments: `customer invoices` and its repeated/case variant return the single-invoice
alternative at rank five (previously six); `failed deliveries` returns the audit
alternative second (previously third). Exact plural evidence is retained, avoiding
the recall loss observed when replacing plural tokens outright. Across the original
queries, no NDCG or Recall@5 regression remains against the legacy baseline.

For the 32 already-matched queries, NDCG@5 is now **0.9737** versus **0.9262** for
the legacy ranker, and Recall@5 is **1.0000** versus **0.9844**. Family-weighted
NDCG@5 is **0.9771** versus **0.8204**. Supplementary validation achieves NDCG@5
and Recall@5 of **1.0000**, with all six no-answer cases empty.

## Scale and limits

There is no explicit tool-count cap in `ToolCatalog`. Capacity depends on total
metadata/token volume, query size, and host memory/CPU—not just the tool count.
Index construction visits all tokens and stores per-document frequencies and corpus
statistics. Each synchronous host search scans every document, checks query tokens
and raw substrings, then sorts the matches (`O(M log M)` for `M` matches). It has no
inverted index, search cache, early top-k pruning, or search-specific resource limit.
Long descriptions and queries increase work; concurrent requests can queue behind
this synchronous CPU work. Guest execution limits do not bound catalog construction.

Discovery defaults to five previews of at most 200 UTF-16 code units each, regardless
of catalog size; **it still ranks the full catalog before paging**. Host `search()`
returns all matches. Snapshot rebuilds pay indexing cost again and may temporarily
coexist with older revisions; the benchmark samples temporary rebuilds but does not
measure actual gateway refresh churn.

`bun run bench:search` exercises the real public catalog/discovery implementation,
not a mocked ranking function. It replicates synthetic tool metadata under unique
namespaces at 100, 1,000, 10,000, and 50,000 tools, plus a 1,000-tool long-description
scenario. Queries cover exact names, intent, plurals, all-tools-match, and no matches.
Assertions protect exact-name priority, full match counts, no-answer behavior, and
the default five-tool page/total/next offset; callback execution would throw.

Earlier pre-stress sample on Apple M3 Pro, macOS arm64, Bun 1.4.3 (20 warmups,
100 timed calls per query; the expanded benchmark now uses 200 and isolated children):

| Tools / descriptions | Build ms | Search median ms range | Search p95 ms range | Approx. retained heap MiB |
| -------------------- | -------- | ---------------------- | ------------------- | ------------------------- |
| 100 / ~112 chars     | 8.27     | 0.014–0.025            | 0.031–0.091         | 0.44                      |
| 1,000 / ~114 chars   | 5.45     | 0.145–0.232            | 0.340–0.525         | 3.71                      |
| 10,000 / ~115 chars  | 43.97    | 2.752–5.773            | 4.183–7.767         | 29.35                     |
| 1,000 / ~2,346 chars | 46.95    | 0.217–0.555            | 0.353–1.180         | 6.54                      |

For 1,000 short-description tools, broad discovery returned five previews in
**0.223 ms median / 0.383 ms p95**, with a **684-byte** result body. These figures
suggest 1,000 tools are inexpensive for this workload, not a production capacity
guarantee. The benchmark is sequential and warm, excludes upstream/QuickJS/MCP/network
costs, and reports single-build timings (the first includes startup/JIT overhead).
The long-description scenario repeats documentation as a length stressor, not
real-world linguistic content. Heap is an approximate post-GC delta after input
metadata already exists; it excludes that input allocation, native/WASM memory,
and peak/RSS. There are no machine-specific latency gates.
The expanded run's peak RSS, queueing, and 50,000-tool budget failure are recorded
in the [stress report](search-stress.md), not represented by this earlier table.
