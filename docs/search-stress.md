# Search accuracy and capacity stress tests

> **Archived study.** Commands/results below describe the earlier experiments.
> Synthetic runners moved to [the search archive](../scripts/studies/search/README.md).
> The maintained [benchmark guide](search-benchmarks.md) documents current BM25
> performance and real-metadata evaluation; historical measurements were not relabeled.

```sh
bun run eval:search         # Original small synthetic dataset and regression gates
bun run eval:search:stress  # Diagnostic synthetic suite; reused after the initial run
bun run eval:search:stress --development  # Development queries only, before validation
bun run eval:search:stress --fresh        # Separately authored validation families
bun run bench:search        # Isolated performance, queued bursts, and rebuilds
```

Stress and benchmark commands write **JSON Lines**, including an environment record,
per-case results, and process exit status. Redirect stdout to files outside the
checkout to retain evidence. They use public catalog/discovery APIs, make no provider
or model calls, and never invoke tool implementations. They remain opt-in, separate
from `bun run check`.

Latest paired results: the original stress suite retains 100% directly relevant-first
and Hit@5, with **100% judged Recall@5/20 and NDCG@5** after
[invoice-filter recovery](#generic-invoice-reader-typo-recovery). The fixed corpus
is 36/36 directly relevant-first, with NDCG@5 **0.998998345369907** after
[invoice-object ranking](#invoice-object-secondary-ranking). Historical measurements below retain their
original policies and manifests; later inspected suites are reused regression
evidence, not newly blind validation or real-user accuracy estimates.

## Accuracy design

`scripts/fixtures/search-scenarios.ts` defines **25 task families and 125 queries**:
20 supported tasks (100 queries) and five unsupported tasks (25 queries). The catalog
contains 65 unique tools. Each family's tools have an explicit grade and explanation:
2 means directly relevant, 1 a useful alternative, and 0 a distractor. Expectations
are authored from the task's operation, entity, scope, and visibility—not derived
from keyword overlap or current rankings. Labels and queries are shared within a
task, not guessed from whether a returned object happens to contain certain text.

Examples include canceling subscriptions versus refunding past payments, production
versus staging rollback, internal ticket notes versus public replies, and stopping a
running synchronization job versus disabling its future schedule. Unsupported tasks
share real vocabulary with read-only tools: deleting paid invoices, initiating bank
transfers, booking flights, unlocking office doors, and translating messages.

Queries include literal commands, independently phrased requests, less explicit
commands, regular plural variations, abbreviations, deliberate misspellings, and
Unicode examples. These categories are not equally sized: the report includes
denominators and per-category results. In particular, Unicode has only two cases,
so it is not a multilingual benchmark.

**Development and validation are split by family:** 12 families/60 queries versus
13 families/65 queries. Each split has 50 answerable queries; development has 10
unsupported requests and validation has 15. There is no random query-level split
that would place paraphrases of the same task on both sides. Tools remain visible
in the shared catalog, as they would in real discovery; the split separates query
families, not tool visibility.

The ranker was frozen before authoring/running these cases. The fixture records the
SHA-256 of `catalog.ts`, `search.ts`, and `bm25.ts`, concatenated in that order. The
runner reports the actual hash and fixture hash for reproducibility. No production
ranking code or judgment was changed to improve the first run's results.

This is hand-authored synthetic validation, not independently collected user traffic
or a permanently blind external test set. Once inspected, validation results should
not be repeatedly tuned against and presented as fresh held-out evidence.

### Competition and catalog changes

The same queries run against the 65-tool core and 1,000/10,000/50,000-tool catalogs:

- **Background:** unrelated museum specimen readers with shared generic read/catalog
  vocabulary, testing corpus-statistic drift without duplicating relevant operations.
- **Competition:** historical help readers with near-identical action names and task
  vocabulary, but descriptions explicitly state they return only prose documentation,
  not live operational data, and cannot perform actions. They are judged irrelevant.

Generated distractors are inserted before the core, so insertion-order ties do not
automatically favor judged targets. Relevant tools are never copied into new
namespaces and silently labeled irrelevant. The generated background is templated,
not 50,000 independently authored real tools; the competition profile is intentionally
adversarial, not an estimate of how common those tools are in production.

The report keeps every top-five result, label, failure, split, and category, plus
changes in top-five membership/order and NDCG relative to the 65-tool core. Exact
qualified-name priority, fixture uniqueness, and metric sanity are asserted. Stress
quality itself is **diagnostic**: exit zero means the harness completed correctly,
not that accuracy is acceptable. Poor results are retained rather than gated away.
The original `eval:search` quality gates remain unchanged.

### Metrics

Both evaluators use `scripts/support/search-metrics.ts`, with hand-calculated checks:

- **Hit@1 / Hit@5:** whether any relevant tool occurs first / in the first five.
- **Direct@1:** whether the first result has grade 2, excluding merely useful alternatives.
- **MRR@5, NDCG@5, Recall@5:** definitions in [the original evaluation guide](search-evaluation.md).
- **Precision@5:** relevant returned tools divided by five, even if fewer are returned.
  A task with one relevant tool has a maximum of 0.2; do not interpret this as a
  target of 1.0 or as first-result accuracy.
- **Irrelevant@5:** actual irrelevant entries returned in the first five, not missing slots.
- **Unsupported false-match rate:** unsupported queries returning any tool / unsupported
  queries. It measures semantic mismatch against the scenario; a lexical match is
  not an explicit claim by the API that the capability exists.

Answerable ranking metrics exclude unsupported queries. Family-weighted aggregates
are also emitted. The current fixture has five queries per family, so answerable
query- and family-weighted aggregates agree apart from floating-point rounding.

## First recorded accuracy result

Apple M3 Pro, Bun 1.4.3, 2026-10-30. The production ranker hash matches the frozen
reference `a2dde97fd7846b02c1bbc7e7ba3a2ce9bbfd618cc6cd6a62b0ba53db2ad2d912`.

| Catalog           | Relevant first | Relevant in top five | NDCG@5 | Unsupported false matches |
| ----------------- | -------------- | -------------------- | ------ | ------------------------- |
| 65-tool core      | 56%            | 74%                  | 0.6539 | 20/25                     |
| 1,000 background  | 57%            | 74%                  | 0.6563 | 20/25                     |
| 50,000 background | 57%            | 74%                  | 0.6563 | 20/25                     |
| 1,000 competing   | 50%            | 62%                  | 0.5643 | 20/25                     |
| 50,000 competing  | 50%            | 61%                  | 0.5600 | 20/25                     |

On validation families alone, Hit@1/Hit@5 are **62%/80%** in the core and
**52%/62%** with 50,000 competing tools. At that competition level, 17 answerable
queries lose NDCG relative to the core and 109 of 125 top-five lists change.

Literal supported commands achieve **95% Hit@1 and 100% Hit@5** in both core and
50,000-tool competition. Paraphrases achieve only **5%/40%** in the core and
**5%/15%** under competition. Of unsupported requests, all five typo variants return
nothing while all 20 other variants return matches: the 80% aggregate does not mean
the system reliably recognizes 20% of unsupported intents.

Failure examples:

- `stop billing me next month` misses the cancellation tool. Short raw query fragments
  such as `me` match names like `deleteCustomer` and `membership`, whose name coverage
  outranks description relevance.
- `cnacel subscripton` returns no tools: no spelling correction exists.
- `give the customer their money back on the same card` retrieves the refund tool
  fifth in the core, but competing help readers push it out of the first five.
- `delete paid invoice` returns inspection/filtering tools despite no deletion capability.

These results supersede any interpretation of the original tuned corpus's 0.9757
NDCG as general accuracy. They expose lexical/name-priority, paraphrase, typo, and
abstention limitations; they are not evidence that the ranker suddenly changed.

## Accuracy improvement follow-up

The production policy was subsequently improved **using development families**, with
the original regression gates kept intact. No model/provider dependency or public
API change was added. `search-language.ts` now owns the explicit English heuristics;
`search.ts` owns vocabulary snapshots, spelling candidates, eligibility, and ranking.

Changes:

- Count meaningful whole name-token groups instead of arbitrary query substrings.
  `me` no longer boosts `membership`. Exact qualified names and existing substring,
  punctuation, Unicode, metadata, and pagination behavior remain supported.
- Ignore conversational filler for scoring, but retain all-filler queries and raw
  substring eligibility. Negation terms are retained, and adjacent explicit negations
  can penalize operation hints. This is not general negation/logic understanding.
- Add limited operation/entity groups and general phrase hints such as `money back`,
  `log ... out`, and `hold off`. They are retrieval suggestions, not guarantees that
  words such as `join`/`invite` or `page`/`article` are interchangeable in every domain.
- Rank a tool's primary operation from the description's leading verb, falling back
  to its action name only when no leading operation is recognized. Thus a history
  reader does not inherit write intent merely by mentioning a write later.
- Add one-edit spelling recovery (including adjacent transposition) for unknown
  ASCII words of 4–32 characters. Search checks at most the first eight scoring
  tokens against length-bucketed public metadata, retains at most three equally near
  corrections, and does not correct known words or alphanumeric identifiers.
- Preserve original token evidence at weight 1; corrections use 0.8 and related
  alternatives 0.35. Phrase-derived hints use 1. Name groups avoid multiplying
  coverage just because plural/synonym alternatives share a concept.
- Require additional evidence for newly generated typo-only matches and reject a
  recognized operation mismatch. Original lexical/substring matches are not silently
  removed; **search is still candidate retrieval, not a capability abstention API**.

Development ablation (50 answerable queries in the 65-tool core):

| Stage                                                               | Hit@1 | Hit@5 |
| ------------------------------------------------------------------- | ----- | ----- |
| Previous ranker                                                     | 50%   | 68%   |
| Meaningful whole-token names + conversational filtering             | 56%   | 76%   |
| Bounded spelling recovery and canonical plural name counts          | 70%   | 90%   |
| Related groups, phrase/operation hints, stricter typo-only evidence | 100%  | 100%  |

The perfect development score is tuning-set evidence, **not general accuracy**.
The final policy was frozen before evaluating validation and fresh families; the
remaining failures below were not used to retune it. Its source fingerprint is
`0ecfaa86e790c92fb27d35e2e55fabf0f5589f974ef6f6d5f35611ff2a13db79`, now covering
`catalog.ts`, `search.ts`, `bm25.ts`, and `search-language.ts` in that order. The old
reference hash covers the original three files; the report identifies the new file
manifest instead of presenting the two manifests as identical.

### Paired results on unchanged original scenarios

| Catalog / split                    | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 |
| ---------------------------------- | ---------------------- | --------------------- |
| Core / all answerable              | 56% / 74%              | 89% / 95%             |
| Core / validation only             | 62% / 80%              | 78% / 90%             |
| 1,000 competing / all answerable   | 50% / 62%              | 89% / 92%             |
| 50,000 competing / all answerable  | 50% / 61%              | 88% / 92%             |
| 50,000 competing / validation only | 52% / 62%              | 76% / 84%             |

Core NDCG@5 improves from **0.6539 to 0.9120**; 50,000-tool competing NDCG@5 from
**0.5600 to 0.8868**. These are meaningful gains, not uniform improvements. Five
core queries lose per-query NDCG relative to the prior ranker: `change the meeting
time`, `rollback prod deploy`, `remove this person from the shared folder`, `write
a staff-only note on the support case`, and `locate fn definition in src`. Four
remain regressions at 50,000-tool competition (the last one was already poor there).
In the first, a useful generic update outranks the dedicated action; the others
expose unsupported abbreviations, scope/action ambiguity, and missing phrase semantics.

Unsupported false matches also worsen from **20/25 to 21/25**. `bok fligth tiket`
now retrieves a flight reader: the short `bok` is not corrected into a recognized
purchase operation, while other corrected terms match. This regression is retained.
The implementation does not make reliable unsupported-request claims.

### Fresh synthetic validation

`scripts/fixtures/search-fresh.ts` adds 12 new families and 48 queries: 32 answerable
queries across eight tasks, plus 16 unsupported requests. Tasks include publishing
release notes, restoring backups, suspending ingestion, replaying exports, current
warehouse stock, DNS resolution, routing changes, and reimbursements. They use a
separate 25-tool core and 1,000 unrelated/competing tools. All families are validation;
they were authored after freezing the policy and were not used for tuning.

The prior-ranker comparison used the frozen `dd7fdc9` source, independent of the
new language helper and weighted scorer. The `--fresh` command emits current results
and hashes; the prior source remains available at that revision for reproduction.

| Fresh catalog   | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 |
| --------------- | ---------------------- | --------------------- |
| 25-tool core    | 59.4% / 78.1%          | 96.9% / 100%          |
| 1,000 competing | 56.3% / 68.8%          | 96.9% / 100%          |

No fresh answerable query loses NDCG against the prior ranker. The remaining first-hit
failure is `which network address does this hostname point to`: a DNS guide precedes
the resolver. Unsupported false matches remain **14/16 for both rankers**. This is
still a small hand-authored synthetic set, not independent real-user accuracy proof.

`Hit@20` and `Recall@20` are now reported to distinguish candidate-retrieval failures
from ordering failures. They do not imply that reranking could recover absent tools.

### Runtime cost of the updated policy

A separate serial rerun on the same M3 Pro / Bun 1.4.3 completed 100/1,000/10,000-tool
cases and the 1,000-tool long-description case. At 1,000 short-description tools:

- Build: **12.0 ms**; approximate extra retained heap: **6.1 MiB** (previously 3.8).
- `customer invoices`: **0.136 ms median**; broad `records`: **0.189 ms median**.
- Default discovery: **0.205 ms median / 0.490 ms p99**.

The 10,000-tool build takes **81.1 ms**, with about **59.5 MiB** extra retained heap;
broad search is **3.07 ms median**. Indexing and retained memory increased because
the policy now keeps token/name evidence and a spelling vocabulary.

The 50,000-tool benchmark still fails the unchanged 1 GiB RSS guard, now after the
first exact-name query workload at **1,149,011,408 bytes**, rather than after broad
searches. Later independent cases still run. This capacity regression is not hidden
by the accuracy gains, and the guard was not raised. See the earlier measurements
below for the pre-improvement benchmark; do not present them as the current policy.

### Specific-evidence and unresolved-typo follow-up

A further development-first change addresses two concrete failures without adding
aliases or relabeling scenarios:

- Generic retrieval alternatives no longer tie with specific entity-name evidence.
  Literal read-name matches are a later tie-breaker; related read-name preference is
  retained only as a fallback when no specific name group matches. This preserves
  useful action-name preference without letting every `query` tool beat a matching
  entity. For ranking, a read request can be satisfied by an export producer.
- Typo-only candidates with no recognized operation are rejected if any scoring
  token remains unknown and uncorrected. Thus corrected `flight`/`ticket` words do
  not resolve opaque `bok`. Fully corrected custom operations remain supported even
  without a built-in operation category. Existing literal/substring eligibility is
  unchanged, and there is still no general capability-abstention policy.

The development metrics remain unchanged with no per-query NDCG losses. Public
contract tests cover specific entity versus generic retrieval names, related-name
fallback, unresolved actions, fully corrected custom operations, and preservation
of original lexical matches.

Paired validation against the immediately preceding policy, using unchanged labels:

| Catalog                   | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core     | 89% / 95%              | 90% / 96%             | 21/25 → 20/25                      |
| Original 1,000 competing  | 89% / 92%              | 90% / 93%             | 21/25 → 20/25                      |
| Original 50,000 competing | 88% / 92%              | 89% / 93%             | 21/25 → 20/25                      |
| Fresh 1,000 competing     | 96.9% / 100%           | 96.9% / 100%          | 14/16 → 14/16                      |

`get report in .csv` recovers the export tool first rather than unrelated query
tools or help readers. `bok fligth tiket` no longer returns a flight reader through
entity-only typo recovery. Core NDCG improves **0.9120 → 0.9220**; 50,000 competing-tool NDCG
improves **0.8868 → 0.8968**. No answerable query loses NDCG against the immediately
previous policy in any of the seven original or three fresh catalog cases.

The earlier five core regressions against the pre-improvement reference are not
claimed resolved: this is a narrower improvement. Unsupported intent detection
remains weak at 20/25 original and 14/16 fresh requests returning matches. The
previously authored fresh suite is reused here as a regression check, not presented
as newly blind evidence. Its cases and the original gates were not changed.

The evaluated policy fingerprint is
`1f54300a428a0ca43059047d177f64876de2ad773f8f833c68eae7cfc94d2e27` over the same
four-file manifest. The performance figures above/below belong to their named prior
policies; this focused follow-up did not repeat the capacity benchmark or claim to
fix its 50,000-tool RSS limit.

### Object-scoped operation follow-up

New development contract cases distinguish relationship changes from destructive
content changes, and dedicated calendar-time actions from generic edits:

- A recognized `remove access/permission/membership` object, or a recognized
  principal removed **from** a workspace/group/project/folder-like scope, refines
  to revocation. The literal `remove` term remains in that contextual group, but
  unrelated destructive aliases such as `delete` do not. Explicit content-deletion
  verbs retain their category; access audit logs and profile records are not
  mistaken for permission assignments merely because they mention access or users.
- Narrow updates to a meeting/appointment/calendar time/date refine to rescheduling.
  Generic properties, multiple fields, titles, descriptions, attendees, or locations
  keep generic-update classification. Non-calendar due-date edits remain updates.
- The same bounded context is used for the leading description action and for
  explicitly negated operations. Read-only descriptions remain read-only hints;
  nouns or instructions later in their text do not become mutation capabilities.
- Dedicated reschedulers get stronger operation agreement than generic updates.
  Generic edit aliases remain discoverable in that contextual group, and generic
  updates get a neutral rather than contradictory operation score, preserving
  useful alternatives ahead of read-only history readers.

These are English clause/object heuristics, not full parsing or named-entity
recognition. Unrecognized principal names and compound instructions remain
ambiguous. No tool is executed, no authorization decision is made, and existing lexical
eligibility and exact-name priority are unchanged.

Development Direct@1 improves **98% → 100%** in the core and 1,000-tool cases.
No development query loses NDCG or Recall@5. The policy was then frozen before
rerunning the original validation and previously authored fresh regression suites;
their labels and gates were unchanged.

| Catalog                   | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core     | 90% / 96%              | 91% / 97%             | 20/25 → 20/25                      |
| Original 1,000 competing  | 90% / 93%              | 91% / 94%             | 20/25 → 20/25                      |
| Original 50,000 competing | 89% / 93%              | 90% / 94%             | 20/25 → 20/25                      |
| Fresh 1,000 competing     | 96.9% / 100%           | 96.9% / 100%          | 14/16 → 14/16                      |

Original validation families alone improve **80%/92% → 82%/94%** for first/top-five
retrieval in the core. Core NDCG@5 improves **0.9220 → 0.9362**; 50,000 competing-tool
NDCG improves **0.8968 → 0.9100**. No answerable query loses NDCG or Recall@5 against
the immediately preceding policy in any of the seven original or three fresh cases.

Concrete paired rankings:

- `remove this person from the shared folder`: `folders.delete` was first and the
  revocation tool absent from the top five; **`folders.revokeCollaborator` is now first**.
- `change the meeting time`: **`meetings.reschedule` is now first**, with the useful
  generic `meetings.updateEvent` second rather than a history reader replacing it.

Two of the five older core NDCG regressions against the pre-improvement reference
are resolved. Three remain: `rollback prod deploy`, `write a staff-only note on the
support case`, and `locate fn definition in src`. Unsupported-request false matches
are unchanged and remain a major limitation; this is not an abstention solution.

The evaluated four-file policy fingerprint is
`2ef9cd46af7c2a325fa2e9b2a0d7e46653ee7abd9c134d8a9c15d2bbb19ed4d3`.
Capacity measurements were not repeated for this focused classification change.

### Technical-abbreviation follow-up

New development cases add four exact whole-token expansions, not a general acronym
or prefix-expansion engine:

| Short form | Full form    | Required context                                                                                    |
| ---------- | ------------ | --------------------------------------------------------------------------------------------------- |
| `prod`     | `production` | Deployment/rollback/environment/cluster context, or paired `deploy`                                 |
| `deploy`   | `deployment` | Rollback/rollout/environment/cluster/infrastructure context, or a prod/production/staging qualifier |
| `fn`       | `function`   | Repo/repository/symbol/compiler/compile/module/function context, source+code, or paired `src`       |
| `src`      | `source`     | The same software context, or paired `fn`                                                           |

Bare forms and the word `code` alone are not sufficient. Development contracts
cover production versus staging (including opposing qualifiers in descriptions),
finance FN codes, image src attributes, opaque actions, literal names, and long-form
queries against technically qualified abbreviated metadata. `locate` is also
recognized as a retrieval verb rather than left as an unresolved action.

Query and document qualification are separate. Full forms are added alongside
literal indexed tokens only when the owning tool's public name/description provides
context. Abbreviated names gain their full-concept name token only if the name
actually contains the short token; unrelated qualifiers appearing only in a
description do not become name evidence. Thus a staging tool mentioning prod in a
warning does not acquire a production name qualifier. Original metadata is returned
unchanged and schemas/private fields remain unindexed.

For a qualified query, the full form has weight 1 alongside the original token,
and short/full spellings share one concept group. Qualified forms are not sent
through unrelated spelling correction. Newly generated abbreviation-only candidates
use the same operation/evidence checks as typo-only candidates: `fn src` can find
software tools, while an opaque `zap fn src` cannot rely on those two nouns alone.
Existing literal and substring matches remain eligible.

The policy was frozen after the new development contracts and original gates passed.
Development metrics were unchanged, without per-query NDCG or Recall@5 losses.
Paired results on the unchanged validation/regression suites:

| Catalog                   | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core     | 91% / 97%              | 93% / 97%             | 20/25 → 20/25                      |
| Original 1,000 competing  | 91% / 94%              | 93% / 95%             | 20/25 → 20/25                      |
| Original 50,000 competing | 90% / 94%              | 92% / 95%             | 20/25 → 20/25                      |
| Fresh 1,000 competing     | 96.9% / 100%           | 96.9% / 100%          | 14/16 → 14/16                      |

Core validation families alone improve **82% → 86% Hit@1** (top-five stays 94%).
Core NDCG@5 improves **0.9362 → 0.9449**; 50,000 competing-tool NDCG improves
**0.9100 → 0.9236**. No answerable query loses NDCG or Recall@5 in any of the seven
original or three reused fresh cases. Every individual unsupported-query match/no-match
outcome is also unchanged, not merely the aggregate count. Labels and gates were not
changed; the reused fresh suite is not presented as newly blind evidence.

Concrete paired rankings:

- `rollback prod deploy`: `deployments.rollbackStaging` was first;
  **`deployments.rollbackProduction` is now first**. Staging remains discoverable for
  explicitly staging queries; the two environments are not aliases.
- `locate fn definition in src`: glossary/café tools preceded the source tool;
  **`source.findSymbol` is now first**.

Only `write a staff-only note on the support case` remains a core NDCG regression
against the original pre-improvement reference. Unsupported intent detection remains
weak at 20/25 original and 14/16 fresh requests returning matches. These bounded
rules are not a semantic model, general abbreviation dictionary, or authorization check.

The evaluated four-file policy fingerprint is
`065c6448fd28590cabc5c7685998cb42dab231f3207ba4fd32dab7b58eeb4904`.
No new capacity timings are claimed for this focused accuracy change.

### Write and communication visibility follow-up

New development contracts cover private creators versus history readers and
misleading public-action names, public replies, explicit reply drafts, existing
comment edits, mixed audiences, denied write capabilities, instructional topics,
private keys, leave-request nouns, and typo-context recovery.

- Scoped imperative `write`/`leave` requests map note/comment objects to creation,
  existing comments to updates, replies to sending, and explicit reply drafts to
  creation. They do not globally turn every `write` or `leave` mention into creation.
- `search-visibility.ts` represents audience as unspecified, ambiguous, or explicitly
  private/public, with separate exclusions. A primary description declaration takes
  precedence over a misleading action name. Instructional topics and denied write
  capabilities do not declare the audience of a read/history result.
- Private/internal/staff-only communication and explicit requester visibility are
  bounded English hints. Mixed public/private requests remain ambiguous; private keys
  or namespace names alone do not establish communication visibility.
- Exact names remain first. Audience conflicts then lose priority, followed by
  communication-operation agreement, affirmative audience support, specific name
  groups, normal operation agreement, literal/read-name fallback, weighted BM25,
  substring coverage, and insertion order. An audience-compatible reader can rank
  above a conflicting public writer, but is not claimed to satisfy the write request.
- Unique spelling corrections feed interpreted context, while exact-name and raw
  substring matching retain the original query. Ambiguous corrections stay scoring
  alternatives. This recovers `wrte a privaet commnet` without guessing among equally
  near interpretations; negation terms are protected from unrelated correction.

These are retrieval hints, **not authorization, privacy enforcement, or proof of
capability**. The policy adds no external service, dependencies, public API changes,
or capability-abstention contract. Original lexical eligibility remains supported.

The policy was frozen after development contracts and existing gates passed.
Development metrics and unsupported-query outcomes were unchanged, with no per-query
NDCG or Recall@5 losses. Paired validation on unchanged scenarios:

| Catalog                   | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core     | 93% / 97%              | 95% / 98%             | 20/25 → 20/25                      |
| Original 1,000 competing  | 93% / 95%              | 95% / 96%             | 20/25 → 20/25                      |
| Original 50,000 competing | 92% / 95%              | 94% / 96%             | 20/25 → 20/25                      |
| Fresh 1,000 competing     | 96.9% / 100%           | 96.9% / 100%          | 14/16 → 14/16                      |

Core NDCG@5 improves **0.944910 → 0.958601** and Recall@5 **0.96 → 0.97**.
At 50,000 competing tools, NDCG improves **0.923650 → 0.937340** and Recall@5
**0.915 → 0.925**. Fresh NDCG remains **0.988466554799108** in all three cases.
No answerable query loses NDCG or Recall@5 across the seven original and three
reused fresh catalog cases. Every unsupported-query match/no-match outcome is
unchanged. Labels and gates were not changed; reused validation is not newly blind evidence.

Both `write a staff-only note on the support case` and `leave a comment for coworkers
that the requester cannot see` now rank **`tickets.addInternalNote` first**. The former
was the last documented regression against the older reference. Its relevant-first
result is verified, but the older raw reports are no longer available for a fresh
full per-query comparison against that reference; no new all-query claim is made.

Unsupported requests still return matches in **20/25 original and 14/16 fresh** cases.
English phrasing, incomplete declarations, ambiguous audiences, and incidental
communication nouns remain limitations. These synthetic improvements are not real-user
accuracy estimates. No new capacity timings are claimed: the previously observed
50,000-tool 1 GiB RSS guard failure remains unresolved.

The current SHA-256 is
`230a30dd91e1f83bb18649f7fd0a065393db17c65e7fd0464a10fcc8023b19b5`, over
`catalog.ts`, `search.ts`, `bm25.ts`, `search-language.ts`, and `search-visibility.ts`
in that order. The new fifth file is explicitly included in the runner's manifest;
earlier hashes retain their historical manifests. After a server restart cleared
temporary JSONL reports, the paired-result matrix survived in the session log, and
the unchanged source fingerprint and both internal-note rankings were reverified.

The full package suites pass **975 tests** (455 codemode, 75 MCP, 445 gateway),
with zero failures. Independent verification also covers the original evaluation gates, typechecking,
formatting, the runnable example, packed consumers, and the standalone binary.
The root `bun run check` still stops at repository-wide lint failures after build
and typecheck; the focused search source/contracts/stress lint check passes. The
existing `filter`/`map` pipelines in the evaluation runner are among those lint
failures and were not changed to alter the frozen baseline or silence the rule.

### Communication-object evidence follow-up

New development contracts exposed an error outside the earlier task families:
`write a private annotation` ranked an unrelated event creator above a tool whose
description says it captures annotations. A recognized create operation was being
treated as stronger evidence than the requested communication object when the
actual tool used an unfamiliar action verb.

The kept policy adds one bounded boolean tie-breaker after audience conflicts and
before communication-operation agreement. A match on a non-operation,
non-visibility note/comment/annotation/message/email group is better than no object
evidence. A tool does not earn extra priority for matching more incidental words.
History readers therefore stay below matching creators, while a relevant tool with
an unfamiliar verb can beat an unrelated generic creator. Existing candidates are
not removed; exact-name priority, metadata, and pagination are unchanged.

Broader variants were **rejected**: arbitrary subject words, and action-like
reply/response evidence, allowed history readers to displace the auto-response
configuration tool in competing catalogs. A new development guard uses scheduled
reply/response configuration to protect operation evidence. The kept rule excludes
those action-like groups. Because the existing validation exposed that boundary,
subsequent runs are explicitly reused regression checks, not newly blind evidence.

`scripts/fixtures/search-communication.ts` adds six separate synthetic families and
18 queries: 12 supported requests for clinical notes, review feedback, handoff
annotations, and maintenance notes; six unsupported diagnosis-note/fax requests.
Its 14-tool core includes unrelated creators and read-only history. The labels were
authored separately from the development contracts and were not changed after
evaluation. The narrow cases deliberately exercise unfamiliar communication verbs;
they are not a representative estimate of general-user accuracy.

Run current results with:

```sh
bun run eval:search:stress --communication
```

The paired comparator used a pre-edit bundle of the prior ranker (source fingerprint
`230a30dd91e1f83bb18649f7fd0a065393db17c65e7fd0464a10fcc8023b19b5`), captured with
`bun build packages/mcp/src/search.ts --target=bun --outfile=<snapshot-path>`
before editing source. Current results use the public `ToolCatalog` API. The runner
emits current rankings, not an embedded copy of that temporary reference bundle.

In all three new catalog cases (core, 1,000 background, 1,000 competing), Hit@1
improves **1/12 → 12/12 (8.3% → 100%)** and NDCG@5 **0.437948 → 1.000000**.
Hit@5 and Recall@5 remain 100%; Precision@5 stays 0.2. This improves ordering, not
candidate precision or capability detection. All six unsupported requests still
return matches before and after. The reused 48-query fresh set retains **96.9%
first / 100% top-five**, NDCG **0.988466554799108**, and **14/16** unsupported matches.

The seven original catalog cases also retain their prior aggregate metrics: core
**95% first / 98% top-five**, NDCG **0.9586009061464026**; 50,000 competing tools
**94% first / 96% top-five**, NDCG **0.9373403098798331**. Unsupported matches remain
**20/25**. Every per-query match count is identical, not merely the negative outcomes.
No answerable query loses NDCG or Recall@5 in the seven original, three reused fresh,
or three focused communication cases. Labels, existing gates, and eligibility were
preserved. Both rejected variants and the reused-validation status remain explicit.

The final five-file fingerprint is
`b5cf40b6bc9b65bf9d525069c9913730ad199439fe82573e332abf18aa8ac64c`.
It matches all 13 completed isolated catalog cases. The original fixed-corpus gate
retains NDCG@5 **0.9783508626455851**, Recall@5 **1**, and no per-query regressions.
Focused catalog/discovery contracts pass **95 tests**, including the rejected-rule
guards. The full package suites pass **980 tests** (460 codemode, 75 MCP, 445 gateway),
with zero failures. Build/typecheck, focused lint, formatting, the example, packed consumers,
and standalone verification pass independently; root `check` remains blocked at
the existing repository-wide lint failures.
No capacity-timing improvement is claimed, and the prior RSS limitation remains.

### Documentation versus data follow-up

Eight new development contracts distinguish requested data from documentation-only
retrieval: hostname resolution, explicit instructions with a mutation topic, guide
edits, ancillary guides beside real data, documentation-file permissions, negated
documentation, operational manual backups, and guide-star coordinates. They verify
observable ordering through the public catalog API without executing a tool.

The bounded policy classifies only affirmative primary documentation declarations:
a retrieval-like leading description verb and a direct docs/guide/manual/tutorial/
instructions/handbook/README/help-text object before a topic clause. The object must
end the primary phrase, optionally with text/content/page-like suffixes. Namespace
names, incidental mentions, mixed result declarations, and metadata/status/permission
objects are insufficient. The guide-star guard prompted a narrower object boundary
before the final freeze, not a change to validation labels.

After exact names and audience conflicts, documentation-only hints get lower
priority for data/action requests and higher priority for explicit documentation
requests. A request to read instructions can mention deleting tasks as its topic;
that does not mean a deletion tool should outrank the instructions. Updating a guide
is still an action on content. Supported adjacent negation does not turn `not
documentation` into a request for a guide. This is not general negation or output
inference: an unclassified tool is **not proved** to produce data or execute an action.
No candidates are removed, no aliases are added, and tool metadata/APIs are unchanged.

The final rule was frozen after all eight development contracts, original gates,
typechecking, and focused lint passed. Development comparisons lose no per-query
NDCG or Recall@5; match counts are unchanged. Existing validation sets are reused
regression checks, not newly blind evidence.

On the reused fresh suite, all three cases (25-tool core, 1,000 background, 1,000
competing) improve **31/32 → 32/32 relevant-first (96.875% → 100%)**. NDCG@5 improves
**0.988466554799108 → 1**; top-five retrieval and Recall@5 remain 100%. The query
`which network address does this hostname point to` now ranks **`dns.resolveHost`
first**, rather than `dns.readGuide`. Unsupported matches remain **14/16**, with
every individual match count unchanged. The focused communication suite remains
100% first/top-five, NDCG 1, with **6/6** unsupported requests still returning matches.

The original core retains **95% first / 98% top-five**, NDCG **0.9586009061464026**.
At 50,000 competing tools, Hit@1 stays 94%, Hit@5 improves **96% → 97%**,
Recall@5 **0.925 → 0.955**, and NDCG **0.9373403098798331 → 0.9497991546422143**.
Useful meeting-update and invoice alternatives recover top-five positions after
documentation competitors lose priority. Original unsupported matches remain **20/25**.
Across all 13 cases there are no per-query NDCG or Recall@5 losses, no label/split
changes, and no changed match counts. This is ordering improvement, not abstention.

The pre-edit reference is fingerprint
`b5cf40b6bc9b65bf9d525069c9913730ad199439fe82573e332abf18aa8ac64c`; its existing
completed reports were verified against source before reuse rather than rerun.
The final five-file fingerprint is
`0f5b40aabe7babdc41a127581e439c222a2fec111a25fc5c0447ed7164725dad`.
The final source matches all 13 isolated cases. The original fixed-corpus gates,
**103 catalog/discovery contracts**, build/typecheck, focused lint, formatting,
example, packed-consumer, and standalone checks pass. The full package suites pass
**988 tests** (468 codemode, 75 MCP, 445 gateway), with zero failures.
Root `check` still stops at the existing
repository-wide lint failures after build/typecheck; later checks run independently.
These remain small synthetic measurements. Ambiguous output descriptions, incomplete
declarations, indirect requests, and unsupported-intent detection remain limitations.
No new capacity timings or resolution of the prior RSS failure are claimed.

### Intent-specific nominal output follow-up

New development contracts distinguish asset anomaly scores, sensor failure risk,
and host latency diagnoses from generic entity readers, links to reports, later
prediction descriptions, and explicitly denied outputs. Additional guards preserve
explicit list/profile requests, single-entity queries, exact names, plural grouping,
and short named-reader requests such as `project artifacts`.

The kept rule applies only when there is **no recognized operation, communication
query, or documentation request**, and at least **three distinct concept
groups** remain. Before the existing name preference it uses three lexical tiers:

1. Every query group occurs in the tool's primary description declaration.
2. Every group occurs somewhere in public name/description metadata.
3. Otherwise, retain the existing partial-match/name ranking.

The primary declaration stops at the first sentence/semicolon boundary, report links,
reference/instruction mentions, or supported denial markers. A reader linking to
predictions can still be a closer lexical fallback than an unrelated entity list,
but it does not earn primary-output priority from those references. Explicit reads,
lists, mutations, communication and guide requests keep their existing policy.
No prediction dictionary, provider/model, schema indexing, candidate filter, or
public API change was added. Coverage is evidence, not proof of capability.

An initial variant allowing two-concept requests was **rejected**: related payment
and account summaries displaced a useful invoice alternative, failing the existing
per-query NDCG/Recall gate. The gate was not weakened. The named-reader development
guard motivated the conservative three-concept boundary; two-word entity/object
requests are too ambiguous for this preference. The reused fixed corpus exposed
that tradeoff, so final comparisons are regression evidence, not blind validation.

The final rule was frozen after the development cases, original gates, typecheck,
and focused lint passed. Original development stress metrics and every match count
remain unchanged, with no per-query NDCG or Recall@5 losses.

Paired against a pre-edit bundle of the immediately preceding ranker:

| Fixed corpus metric     | Before             | After              |
| ----------------------- | ------------------ | ------------------ |
| Relevant first          | 35/36 (97.22%)     | 36/36 (100%)       |
| Directly relevant first | 34/36 (94.44%)     | 35/36 (97.22%)     |
| NDCG@5                  | 0.9783508626455851 | 0.9908279986246858 |
| Recall@5                | 1                  | 1                  |

`customer activity churn` changes from `billing.listCustomers`, `crm.health`,
`crm.overview` to **`crm.health`, `crm.overview`, `billing.listCustomers`**. Its
NDCG improves **0.6590018048024133 → 1**. `workspace record webhook` also improves
NDCG by retaining the relevant action ahead of generic inventory, although a useful
audit reader remains first; relevant-first is not the same as directly relevant-first.
No fixed-corpus or supplementary query loses NDCG or Recall@5 against the immediately
previous policy. Original and supplementary no-answer outcomes are unchanged.

All 13 unchanged stress cases retain their prior metrics, with no per-query NDCG or
Recall@5 losses: original core **95%/98% first/top-five**, 50,000 competing **94%/97%**,
and reused fresh/communication sets **100%/100%**. Every per-query match count is
identical. Unsupported matches remain **20/25 original, 14/16 fresh, and 6/6 focused
communication**. No labels or splits changed, and no new unsupported-intent claim is made.

The pre-edit source fingerprint was
`0f5b40aabe7babdc41a127581e439c222a2fec111a25fc5c0447ed7164725dad`; saved completed
stress reports were verified against it before reuse. The fixed/supplementary paired
comparison used a pre-edit bundle, while current searches use the public catalog API.
The final five-file fingerprint is
`6bba8eefab77d9132f4c7ed9f32008dbd58bccbad8123f3fd40371bcff15ce06`.

The index now retains one additional normalized primary-declaration string per tool,
using padded whole-token membership rather than another token Set. This has a
storage cost, not a claimed memory optimization over the prior policy. The existing
1,000-tool benchmark scenario completes its memory checks as a smoke test; no paired
latency estimate or new 50,000-tool capacity claim is made. The prior RSS limitation
remains unresolved. These are small reused synthetic corpora, not real-user accuracy.

Verification passes **995 package tests** (475 codemode, 75 MCP, 445 gateway), with
zero failures, including **110 catalog/discovery contracts**. Original evaluation
gates, build/typecheck, focused lint, formatting, the example, packed consumers,
and standalone checks also pass. Root `check` still stops at the existing repository-wide
lint failures after build/typecheck; the later checks were run independently.

### Standing-mail responder follow-up

Inspection of the remaining 50,000-tool first-result failures found six queries
across five families: four labelled paraphrase, one ambiguous, and one abbreviation.
Three relevant tools were outside the top five. Two failures shared one concrete
feature: configuring a standing mail responder versus sending a manual reply,
reading settings, or performing an unrelated generic update. The recurring-message
paraphrase was absent even from the top 20; the OOO shorthand ranked the setting
tool second behind a calendar editor.

Ten separate development cases cover recurring absence announcements, automatic
and OOO mailbox shorthand, read-only settings including explicit negation, one-time
manual replies, HTTP auto-response headers, calendar-only OOO status, instructions,
exact names, and unrelated automatic archiving. The bounded correction adds only
scoped language hints, not a new global ranking key or an automation engine:

- Recognize an explicit automated reply in mail/absence context, or a supported
  absence announcement triggered by incoming mail. Its free-text recurrence form
  uses a 100-character trigger span without crossing sentence/semicolon boundaries.
- Qualifying requests group auto/automatic, reply/response/responder,
  email/mail/mailbox/inbox, and absence/OOO/vacation terminology. Outside that context
  the new groups are not expanded. Canonical cue words are protected from unrelated
  spelling correction rather than treated as typos.
- Add automatic/reply/mailbox hints, and an absence hint when supported. A recurring
  announcement can imply configuration; a primary read remains a read. Explicit
  one-time/manual requests suppress the standing-rule interpretation. HTTP responses,
  calendar-only status, and archiving mail do not acquire responder semantics.
- Mark qualifying requests as communication queries without inventing private/public
  visibility or permissions. Existing operation and name preferences do the ranking;
  no tool is called and no capability or authorization claim follows from the hints.

The rule was frozen after the new cases, original gates, typecheck, and focused lint
passed. Existing development metrics and match counts were unchanged. All labels and
splits remain fixed. These are reused regression suites, not newly blind validation.

| Catalog                               | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core                 | 95% / 98%              | 96% / 99%             | 20/25 → 20/25                      |
| Original 1,000 competing              | 95% / 97%              | 96% / 98%             | 20/25 → 20/25                      |
| Original 50,000 competing             | 94% / 97%              | 96% / 98%             | 20/25 → 20/25                      |
| Reused fresh 1,000 competing          | 100% / 100%            | 100% / 100%           | 14/16 → 14/16                      |
| Focused communication 1,000 competing | 100% / 100%            | 100% / 100%           | 6/6 → 6/6                          |

At 50,000 competing tools, NDCG@5 improves **0.9497991546422143 → 0.9634898571064998**
and Recall@5 **0.955 → 0.965**. Core NDCG improves **0.9586009061464026 →
0.9686009061464026**. No supported query loses NDCG or Recall@5 in any of the 13
catalog cases. Every unsupported-query match/no-match outcome is unchanged. Paired
fixed/supplementary comparisons also have no losses: fixed-corpus relevant-first
remains **36/36**, NDCG **0.9908279986246858**, and Recall@5 **1**.

Both `tell people I'm away whenever they email me` and `set OOO auto response` now
rank **`mail.setVacationReply` first** at 50,000 competing tools. The latter also
puts the settings reader second rather than an unrelated editor.

Scoped synonym candidates can change, so total match counts are not claimed fixed.
For example, at 50,000 competing tools the literal automatic-vacation query changes
**7,994 → 5,998** matches as standing replies stop expanding into a generic send
group; OOO shorthand changes **5,999 → 7,999** after acquiring mailbox concepts.
Original literal/substring eligibility and public metadata/API shapes remain intact.
No negative outcome is hidden by those supported-query candidate changes.

Four first-result failures remain: nearby coffee, preventing a person's directory
access, the unpaid-bill paraphrase, and combining duplicate contact records. The first
two are still outside the top five. They need different spatial, permission,
negation, or consolidation context and were not patched during this frozen step.
Unsupported-intent detection remains weak, and these synthetic gains are not a
production accuracy guarantee. Ambiguous automation, compound instructions, indirect
reads, and unrecognized recurrence phrasing remain limitations.

The pre-edit fingerprint was
`6bba8eefab77d9132f4c7ed9f32008dbd58bccbad8123f3fd40371bcff15ce06`; existing
completed reports were verified against source before reuse. The final five-file
fingerprint is
`63038de2803d3fd03ebb4dcf5d18f50c9f5dd3915543c0eddb2720193474bc6e`.

Verification passes **1,005 package tests** (485 codemode, 75 MCP, 445 gateway),
including **120 catalog/discovery contracts**, with zero failures. Original gates,
build/typecheck, focused lint, example, packed-consumer, and standalone checks pass.
Root `check` still stops at the pre-existing repository-wide lint failures after
build/typecheck; later checks run independently. No new capacity timings or resolution
of the existing 50,000-tool RSS limitation are claimed.

### Scoped access-prevention follow-up

Ten separate development cases distinguish preventing a principal's access from
deleting content, stopping a scanner, or revoking unrelated sessions. They include
unknown names with explicit content-preservation clauses, named user roles, direct
denial of access, workspace scopes, opaque revoker names, primary blocking
descriptions, read and negated requests, instructions, exact names, and ordinary
identity-directory session queries.

The bounded interpretation requires a leading stop/prevent/block/deny command,
an access/open/read/view/enter action, and a recognized resource. Its actor phrase
is limited to 80 characters and its resource modifiers to five known words. Principal
role terms or explicit access wording suffice; otherwise, opening/reading requests
need supported content-preservation wording in the following 180 characters. Known
process actors keep cancellation behavior. Names alone do not establish a person,
identity, or permission state.

Only this recognized context adds revocation hints and related folder/directory
terms. It reuses the scoped subject/action preferences previously used for
communication: match the recognized resource before unrelated subjects, then match
the requested operation before generic names. Thus an opaque but correctly described
revoker can beat a strongly named delete tool or an unrelated session revoker.
Readers can remain useful scoped fallbacks without being claimed to perform a write.

The same positive primary shape can classify a tool description as revocation;
read instructions and negated prefixes do not acquire that declaration. The scope
does not globally equate filesystem folders with identity directories. Prevention
cue words are protected from unrelated spelling corrections, not globally treated
as revocation verbs. No authorization, identity lookup, file-preservation guarantee,
rollback, or execution occurs during search.

The rule was frozen after the new cases, original gates, typecheck, and focused lint
passed. Existing development metrics and every match count were unchanged. Labels,
splits, and gates remained fixed; all existing suites are reused regression evidence.

| Catalog                               | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core                 | 96% / 99%              | 97% / 100%            | 20/25 → 20/25                      |
| Original 1,000 competing              | 96% / 98%              | 97% / 99%             | 20/25 → 20/25                      |
| Original 50,000 competing             | 96% / 98%              | 97% / 99%             | 20/25 → 20/25                      |
| Reused fresh 1,000 competing          | 100% / 100%            | 100% / 100%           | 14/16 → 14/16                      |
| Focused communication 1,000 competing | 100% / 100%            | 100% / 100%           | 6/6 → 6/6                          |

At 50,000 competing tools, NDCG@5 improves **0.9634898571064998 → 0.9734898571064998**
and Recall@5 **0.965 → 0.975**. Core NDCG improves **0.9686009061464026 →
0.9786009061464026**. No supported query loses NDCG or Recall@5 in any of the 13
cases. Every query's match count, including unsupported queries, is unchanged.
Fixed and supplementary paired results also have no losses: fixed-corpus relevant-
first stays **36/36**, NDCG **0.9908279986246858**, and Recall@5 **1**.

`stop Alex opening this directory but leave the documents alone` now ranks
**`folders.revokeCollaborator` first**, up from **16th** at 50,000 competing tools.
The scoped reader is second; unrelated process cancellation no longer leads.
Three first-result failures remain at that scale: nearby coffee, the unpaid-bill
paraphrase, and combining duplicate contacts. Only nearby coffee remains outside
the top five. Those spatial, negation, and consolidation patterns were not changed
during this frozen step. Unsupported detection remains weak at 20/25, 14/16, and
6/6 requests returning matches across the respective suites.

The pre-edit fingerprint was
`63038de2803d3fd03ebb4dcf5d18f50c9f5dd3915543c0eddb2720193474bc6e`; completed
baseline reports were verified against source before reuse. The final five-file
fingerprint is
`5a7f2c001f4166028629a54d5b8610ddb19b39c629077095bad9cf57ae102b99`.

Verification passes **1,015 package tests** (495 codemode, 75 MCP, 445 gateway),
including **130 catalog/discovery contracts**, with zero failures. Original gates,
build/typecheck, focused lint, example, packed-consumer, and standalone checks pass.
Root `check` remains blocked by existing repository-wide lint failures after
build/typecheck; later checks run independently. These bounded English hints do not
resolve arbitrary actor types, compound instructions, unfamiliar resource names,
or ambiguous directory meanings. Synthetic gains are not real-user accuracy or
capability guarantees; no new capacity timings or RSS-limit fix are claimed.

### Contextual nearby-place follow-up

Sixteen separate development contracts distinguish physical café lookup from
generic records, dictionary definitions, news, commodity prices, and closing a
venue account. They cover coffee/cafe/café, composed/decomposed accents, plural
forms, near/nearby/nearest/closest and `close by`, lookup phrasing, landmarks such
as a history museum, ordinary bare coffee, creation, negated topics, exact names,
and alias-only candidate evidence with preservation of existing literal matches.

The kept interpretation requires a supported read/nominal lookup, a coffee/café
term, and a proximity cue. It does not replace a recognized mutation or explicit
documentation request. Recognized news/definition/recipe/commodity-price topics
and adjacent negated venue/proximity terms suppress the interpretation. Topic
checks stop before a `near`/`close to` landmark, rather than treating the history
museum in a location reference as a request for café history.

Within that context only, coffee/cafe/café forms share one name-match group and
proximity words share another. `close by` maps to proximity without making `close`
an action-name alternative. Find/café/nearby hints improve retrieval and ranking;
canonical cue words are protected from unrelated spelling corrections. Metadata is
not rewritten, accents are not globally folded, and no actual location, distance,
availability, nearest-venue computation, or tool execution occurs.

The first frozen prototype improved ranking but was **not kept** because inferred
read aliases expanded some noun queries from about 2,000 candidates to 49,965 at
50,000 competing tools. A new development contract motivated an evidence guard:
an alias-only nearby-place candidate must contain a café or proximity term. Original
literal/substring matches remain eligible, including literal nearby events. This is
not a capability-abstention policy or a hard venue-type filter. The stricter rule
was frozen before rerunning paired evaluation; no labels or gates were changed.

Existing development metrics and match counts remain unchanged, with no NDCG or
Recall@5 losses. All existing validation suites are reused regression checks, not
newly blind evidence. Paired against the immediately preceding ranker:

| Catalog                               | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core                 | 97% / 100%             | 98% / 100%            | 20/25 → 20/25                      |
| Original 1,000 competing              | 97% / 99%              | 98% / 100%            | 20/25 → 20/25                      |
| Original 50,000 competing             | 97% / 99%              | 98% / 100%            | 20/25 → 20/25                      |
| Reused fresh 1,000 competing          | 100% / 100%            | 100% / 100%           | 14/16 → 14/16                      |
| Focused communication 1,000 competing | 100% / 100%            | 100% / 100%           | 6/6 → 6/6                          |

At 50,000 competing tools, NDCG@5 improves **0.9734898571064998 → 0.9834898571064998**
and Recall@5 **0.975 → 0.985**. Core NDCG improves **0.9786009061464026 →
0.9842941405656687**. `where can I get a coffee near me` now ranks **`places.findCafe`
first**, up from **10th**, followed by related café news/definition tools rather than
leading with unrelated read operations. Every supported query now has a relevant
tool in the top five at all original catalog sizes. Hit@5 100% does not mean all
graded alternatives are retrieved: Recall@5 at 50,000 competing tools is 98.5%.

No query loses NDCG or Recall@5 across the 13 cases. Individual unsupported-query
match/no-match outcomes are unchanged. Fixed and supplementary paired metrics also
remain unchanged: fixed relevant-first **36/36**, NDCG **0.9908279986246858**, and
Recall@5 **1**. Two first-result failures remain at 50,000 competing tools: the
unpaid-bill paraphrase and combining duplicate contacts; neither is outside the top five.

Candidate breadth and noise are not uniformly improved. In competing catalogs,
`find café nearby` drops **49,965 → 7,995** candidates after generic alias-only readers
are rejected. The kept `cafés nearby` result count is **2,000**, not the rejected
prototype's 49,965; its pre-change count was 1,999. `cafee nerby` also gains one
related dictionary fallback. In background catalogs those two queries each have
**1 → 2 irrelevant returned results within five**, raising average Irrelevant@5
**3.15 → 3.17** while Precision@5 stays 0.216 under its fixed-five denominator.
This is an explicit returned-noise regression, not hidden by unchanged first-hit,
NDCG, and recall. At 50,000 competition, average Irrelevant@5 improves **3.62 → 3.61**
and Precision@5 **0.212 → 0.214**. This correction improves supported-request ranking,
not general semantic understanding or unsupported-intent detection.

The pre-edit fingerprint was
`5a7f2c001f4166028629a54d5b8610ddb19b39c629077095bad9cf57ae102b99`; saved completed
reports were verified against source before reuse. The final five-file fingerprint is
`1f106e6d6e1ada851497dc64e3837b661b17338287d432e15d871ce46ac57b5c`.

Verification passes **1,031 package tests** (511 codemode, 75 MCP, 445 gateway),
including **146 catalog/discovery contracts**, with zero failures. Original gates,
build/typecheck, focused lint, example, packed-consumer, and standalone checks pass.
Root `check` remains blocked by pre-existing repository-wide lint failures after
build/typecheck; later checks run independently. Ambiguous venue subtypes, indirect
phrasing, other place categories, and unadvertised tool capabilities remain outside
these bounded English hints. No real-user accuracy, new capacity timings, or fix
for the existing RSS limitation is claimed.

### Payment completion and deadline follow-up

Twenty-four new development contracts distinguish negated payment completion from
paid records and separate unpaid bills from overdue bills. They cover past-deadline
expectations with an omitted repeated predicate, passive contractions including curly
apostrophes, plural noun-headed requests, not-yet-due bills, broad unpaid lists with
future-due examples, paid-after-deadline receipts, mixed/partial completion, promised
future payments, unpaid leave, mutations, instructions, exact names, misleading
status names, and matching-state writers versus readers.

`search-payment.ts` owns a discriminated scope union: unspecified, ambiguous, or
specified completion and/or deadline evidence. Completion is paid/unpaid/unknown;
deadline is past/not-past/unknown. The specified type requires at least one known
axis. This avoids treating every unpaid bill as overdue or every mention of paid as
completed payment. The helper recognizes bounded explicit negation, expectation,
and deadline phrases; it does not read actual invoices, calculate timestamps, move
money, or implement general temporal/Boolean language reasoning.

The kept interpretation applies only to recognized invoice/bill retrieval: explicit
read requests or supported nominal heads, excluding mutations, documentation, and
communication requests. It normalizes plural heads and protects canonical state
and contraction cues from unrelated spelling correction. Scope-specific name groups
do not equate paid with unpaid. Overdue hints require unpaid plus past-deadline
evidence; not-yet-paid alone remains broader. Paid-after-deadline receipts stay paid,
while future possibility alone does not establish completed payment. Primary
description declarations, not action names or denied capabilities, supply tool scope.

Financial retrieval reuses scoped invoice/bill subject and read-operation priority,
so a matching-state writer cannot defeat a reader. State preference then ranks exact
advertised scopes, partial/narrower scopes, unknown scopes, and conflicting states.
A generic unpaid reader wins over an overdue-only subset for a broad unpaid request;
an overdue reader wins when both completion and deadline are requested. This is not
proof that an endpoint supports every filter or that a returned record has that state.
Unclassified tools remain candidates, and conflicting-state literal matches are not
silently removed.

New alias-only payment candidates require invoice/bill evidence. Inferring read intent
from a nominal bill request does not inject a generic read hint into retrieval. Thus
state hints do not pull in every unrelated reader or overdue task. Original literal/
substring eligibility, metadata, pagination shape, and exact-name precedence remain.

The first frozen attempt improved secondary rankings but **did not fix** the main
first-result failure: its request guard accepted singular `bill` but skipped plural
`bills` at a noun-headed start. Separate plural-headed development cases reproduced
that bug, and a conservative late/unpaid case guarded deadline inference before the
corrected rule was frozen again. No validation labels or quality gates were changed.
A temporary comparison also wrongly assumed fixed candidate counts; counts are now
reported rather than asserted equal. Repository quality gates were not relaxed.

Existing development NDCG/Recall@5 and match counts remain unchanged. The final rule
was frozen after all new cases, original gates, typecheck, and focused lint passed.
All existing suites are reused regression evidence, not newly blind validation.

| Catalog                               | Previous Hit@1 / Hit@5 | Updated Hit@1 / Hit@5 | Unsupported matches before → after |
| ------------------------------------- | ---------------------- | --------------------- | ---------------------------------- |
| Original 65-tool core                 | 98% / 100%             | 99% / 100%            | 20/25 → 20/25                      |
| Original 1,000 competing              | 98% / 100%             | 99% / 100%            | 20/25 → 20/25                      |
| Original 50,000 competing             | 98% / 100%             | 99% / 100%            | 20/25 → 20/25                      |
| Reused fresh 1,000 competing          | 100% / 100%            | 100% / 100%           | 14/16 → 14/16                      |
| Focused communication 1,000 competing | 100% / 100%            | 100% / 100%           | 6/6 → 6/6                          |

At 50,000 competing tools, NDCG@5 improves **0.9834898571064998 → 0.9928339906782858**
and Recall@5 **0.985 → 0.99**. Core NDCG improves **0.9842941405656687 →
0.9928339906782858**, with Recall@5 staying 0.99. `which bills should have been paid
by now but haven't` now ranks **`invoices.listOverdue` first and `invoices.query`
second**, rather than leading with paid readers. Literal overdue/outstanding queries
also retain useful alternatives higher. No supported query loses NDCG or Recall@5
in any of the 13 catalog cases, and none gains more irrelevant results within five
relative to this step's baseline. Background average Irrelevant@5 stays 3.17; at
50,000 competition it improves **3.61 → 3.60**, Precision@5 **0.214 → 0.216**.

Individual unsupported-query match/no-match outcomes are unchanged. Paired fixed and
supplementary metrics also remain unchanged: fixed relevant-first **36/36**, NDCG
**0.9908279986246858**, Recall@5 **1**, and no per-query losses. Only `make these
duplicate people records into one contact` remains a first-result miss in the
original 50,000-tool suite; every supported query still has a relevant top-five result.
The distinction between Hit@5 and full judged-alternative Recall@5 remains important.

Candidate counts are not fixed by this correction. The fixed-corpus `find overdue
invoices` changes **31 → 7** matches as unrelated alias-only readers lose eligibility.
At 50,000 competition, `list overdue unpaid invoices` changes **49,965 → 4,004**;
the negated-completion paraphrase changes **11,996 → 11,997**, recovering the generic
invoice query alternative. These supported-query changes are explicit, not hidden
as abstention or a claim of reliable unsupported-intent detection. The earlier
nearby-café fallback-noise tradeoff remains; it was not changed in this step.

The pre-edit fingerprint was
`1f106e6d6e1ada851497dc64e3837b661b17338287d432e15d871ce46ac57b5c`, covering five
files; completed baseline reports were verified before reuse and a pre-edit bundle
supplied the fixed-corpus comparator. The current manifest adds `search-payment.ts`
as file six after `catalog.ts`, `search.ts`, `bm25.ts`, `search-language.ts`, and
`search-visibility.ts`. The evaluated six-file fingerprint is
`75fb18484000bb996c1789d587666b5643d23e7ffd6c720044f91cb5e370604f`.
Earlier fingerprints retain their historical manifests and are not byte-identical
manifest comparisons.

Verification passes **1,055 package tests** (535 codemode, 75 MCP, 445 gateway),
including **170 catalog/discovery contracts**, with zero failures. Original gates,
build/typecheck, focused lint, example, packed-consumer, and standalone checks pass.
Root `check` remains blocked by pre-existing repository-wide lint failures after
build/typecheck; later checks run independently. Unrecognized accounting states,
compound filters, complex temporal references, and ambiguous invoice/bill meanings
remain limitations. These synthetic gains do not prove real-user accuracy, actual
payment state, authorization, or parameter support. No new capacity timings or
resolution of the existing RSS limitation are claimed.

### Contact consolidation follow-up

Eighteen new development contracts distinguish making several duplicate contacts,
person records, or address-book entries into one contact from duplicate detection,
deletion, creation, copies, reports, field updates, instructions, and negated
commands. They also cover explicit merges through opaque endpoint names, primary
turn-into-one descriptions, unrelated ledger mergers, broad person-record detectors,
incidental contact details in invoice lookups, exact names, and preservation of
unrelated merge requests.

The bounded rule recognizes explicit primary contact merges and positive leading
make/turn requests with typed duplicate inputs, plural/multiple-record evidence, and
an explicit one/single contact/record/entry result. It does not globally treat make
as create or merge. Field/report/copy/template subjects and new/copy outputs do not
qualify. A primary detection read stays a read, even when possible consolidation is
mentioned later. The same positive primary shape can classify a tool description;
instructional topics or later sentences do not become mutations.

The rule reuses scoped subject/action preference rather than adding a global
ranking boost. Metadata distinguishes explicit contact/address-book evidence from
broader person-record evidence. Only the former supplies mutation subject priority;
a read request can also use the latter. This separation prevents an unrelated
person-associated billing merger from beating an address-book merger while keeping
a person-record detector ahead of a writer. Typed duplicate-input binding also
prevents incidental supplier contact details from taking over an invoice lookup.

Qualified aliases add contact/merge retrieval hints, not globally indexed person/
contact synonyms. Make/turn cue words are protected from unrelated spelling
corrections. New alias-only candidates require the corresponding contact evidence;
original literal/substring matches remain eligible. No people are resolved, no
duplicates are identified, and no records are actually merged or deleted by search.
The text describing retention is not a guarantee that a later tool call preserves
data; callers still need full schema/capability and authorization checks.

The first development variant was too broad about person records and incidental
contact mentions. Separate billing-merger and invoice-lookup cases reproduced those
errors before the rule was frozen. The final rule passed all new cases, original
gates, typecheck, and focused lint before evaluation. Existing development metrics
and match counts remain unchanged. No labels, splits, or quality gates changed;
the suites below are reused regression evidence, not newly blind validation.

| Catalog                               | Previous direct/relevant-first | Updated direct/relevant-first | Hit@5 before → after | Unsupported matches before → after |
| ------------------------------------- | ------------------------------ | ----------------------------- | -------------------- | ---------------------------------- |
| Original 65-tool core                 | 99%                            | 100%                          | 100% → 100%          | 20/25 → 20/25                      |
| Original 1,000 competing              | 99%                            | 100%                          | 100% → 100%          | 20/25 → 20/25                      |
| Original 50,000 competing             | 99%                            | 100%                          | 100% → 100%          | 20/25 → 20/25                      |
| Reused fresh 1,000 competing          | 100%                           | 100%                          | 100% → 100%          | 14/16 → 14/16                      |
| Focused communication 1,000 competing | 100%                           | 100%                          | 100% → 100%          | 6/6 → 6/6                          |

Every one of the original suite's **100 supported queries** now has a directly
relevant first result at every tested catalog size/profile, including 50,000
competing tools. `make these duplicate people records into one contact` changes from
`contacts.findDuplicates`, `contacts.merge`, `contacts.delete` to **`contacts.merge`,
`contacts.findDuplicates`, `contacts.delete`**. NDCG@5 improves **0.9928339906782858 →
0.9965246931425713** across all seven original cases. Hit@5 stays 100%, while
Recall@5 stays 99%: some graded secondary alternatives are still missing or
non-ideally ordered. Perfect first-hit on this reused synthetic set is not perfect
retrieval, capability confidence, or real-user accuracy.

No supported query loses NDCG or Recall@5 across the 13 cases, and no original query
returns more irrelevant results within five relative to this step's baseline. Core
Precision@5/Irrelevant@5 stay **0.216/3.17**; competition stays **0.216/3.60**.
Every unsupported-query match/no-match outcome and negative result count is unchanged.
Fixed/supplementary metrics also remain unchanged: fixed relevant-first **36/36**,
direct-first **35/36**, NDCG **0.9908279986246858**, Recall@5 **1**, and no per-query
losses. The useful audit reader still precedes the direct action for the fixed
`workspace record webhook` request; that corpus is not claimed perfect direct-first.

Candidate counts may change while judged supported requests retain retrieval: at 50,000
competition, `combine these two address book entries without losing details`
changes **17,991 → 15,994** matches after unrelated alias-only mergers lose
eligibility. Prior literal matches, public metadata, pagination shape, and exact
names are retained. The earlier nearby-café dictionary-fallback noise tradeoff and
weak unsupported-intent detection remain, rather than being hidden by 100% first-hit.

The pre-edit six-file fingerprint was
`75fb18484000bb996c1789d587666b5643d23e7ffd6c720044f91cb5e370604f`; completed
reports were verified before reuse and a pre-edit bundle supplied the fixed-corpus
comparator. The unchanged six-file manifest now evaluates to
`edd03c6d4e0bc9835b3a8d8307cf88adb3058c0cce777b25314d7642242c5a55`.

Verification passes **1,073 package tests** (553 codemode, 75 MCP, 445 gateway),
including **188 catalog/discovery contracts**, with zero failures. Original gates,
build/typecheck, focused lint, formatting, example, packed-consumer, and standalone
checks pass. Root `check` still stops at
pre-existing repository-wide lint failures after build/typecheck; later checks run
independently. Ambiguous address books, unfamiliar quantifiers, compound/hypothetical
instructions, and unadvertised tool capabilities remain limitations. No new capacity
timings, data-safety guarantees, or resolution of the existing RSS limit are claimed.

### Webhook purpose follow-up

Eighteen new development contracts distinguish subscription/configuration from
activity-audit retrieval using dataset-row and project-item scenarios. They cover
scoped nominal queries, explicit setup, current subscription reads, registration
history, history with incidental mutation words, denied setup capabilities,
audit-log event topics, related audit fallbacks, retries, deletion, documentation,
remote HTTP/URL callbacks versus programming callbacks, exact names, and bare
webhook mentions. Assertions use the public catalog API, without executing tools.

`search-webhook.ts` adds a bounded **purpose preference**, not create/read aliases
or a new eligibility filter. Query and description interpretation uses webhook
wording, or callback wording accompanied by HTTP/URL/endpoint evidence. Primary
heads stop before supported topic clauses; description denial/later-clause text
does not supply setup purpose. A read/history head remains a read even if later
text mentions registration/configuration. Subscription settings reads and setup
share a purpose but retain distinct primary read/configuration preferences.

Scoped nominal webhook queries prefer subscription/configuration over activity
readers without being interpreted as a creation command. Bare `webhook` remains
unspecified. Explicit delivery actions and deletion retain the existing operation
policy; explicit instructions retain the documentation policy. A setup request
whose event topic is audit-log changes is not itself an audit-history request.
Related audit/subscription tools remain preferred fallbacks ahead of unrelated
metadata, rather than losing eligibility or being asserted to execute setup.

The rule was frozen after all new cases, the existing evaluation gates, typecheck,
and focused lint passed. Development NDCG and Recall@5/20 have no losses, and all
match counts are unchanged. The complete pre-edit reports were reused only after
verifying their source fingerprint. Existing corpora are reused regression
evidence, **not newly blind validation or real-user accuracy measurements**.

Paired fixed-corpus rankings for `workspace record webhook`:

| Position | Before                             | After                              |
| -------- | ---------------------------------- | ---------------------------------- |
| 1        | `workspace.audit` (related)        | **`hooks.subscribe` (direct)**     |
| 2        | `hooks.subscribe` (direct)         | `workspace.audit` (related)        |
| 3        | `workspace.inventory` (irrelevant) | `workspace.inventory` (irrelevant) |

Its NDCG@5 improves **0.7967075809905066 → 1**, with seven candidates and both judged
alternatives retained. It is the only changed fixed/supplementary ranking. Fixed
direct-first improves **35/36 → 36/36 (100%)**; relevant-first stays 36/36, NDCG@5
**0.9908279986246858 → 0.9964750102638384**, and Recall@5/20 stays **1/1**. The
remaining fixed NDCG gaps concern secondary ordering for invoice and scheduling
queries, not directly relevant-first failures. Supplementary metrics remain perfect
on their judged queries; no fixed/supplementary candidate identities are added or lost.

All **13 unchanged stress catalog cases** retain their previous top-five rankings,
candidate counts, Precision@5, returned Irrelevant@5, and supported-query metrics:

| Suite                                  | Direct-first / Hit@5 | NDCG@5             | Recall@5 / Recall@20 | Unsupported matches before → after |
| -------------------------------------- | -------------------- | ------------------ | -------------------- | ---------------------------------- |
| Original, all seven size/profile cases | 100% / 100%          | 0.9965246931425713 | 99% / 99%            | 20/25 → 20/25                      |
| Reused fresh, all three cases          | 100% / 100%          | 1                  | 100% / 100%          | 14/16 → 14/16                      |
| Focused communication, all three cases | 100% / 100%          | 1                  | 100% / 100%          | 6/6 → 6/6                          |

No supported query loses NDCG, Recall@5, or Recall@20 across the fixed/supplementary
corpora or stress cases. Every unsupported-query match/no-match outcome and result
count is unchanged. The two original stress alternative-retrieval gaps remain:
`rescedule meetng` still misses `meetings.updateEvent`, and `overdu unpiad invoces`
still misses `invoices.query`; each has Recall@5/20 **0.5/0.5**. These are eligibility
gaps, not solved by the webhook ordering preference. Prior café variants' dictionary
fallback noise also remains. Perfect first-hit does not mean perfect alternative
recall, unsupported-request detection, or generally correct capability reasoning.

The pre-edit six-file fingerprint is
`edd03c6d4e0bc9835b3a8d8307cf88adb3058c0cce777b25314d7642242c5a55`. A pre-edit
bundle supplies the fixed/supplementary comparator; original/fresh/communication
reports were verified against that fingerprint before reuse. The new manifest adds
`search-webhook.ts` as file seven after `catalog.ts`, `search.ts`, `bm25.ts`,
`search-language.ts`, `search-visibility.ts`, and `search-payment.ts`. Its fingerprint is
`72ce6f3ed2921bb72eb74524bf3499a9676c181d69c5752bf3ddf4b04febd78f`.
Earlier six-file hashes retain their historical manifest; compare manifests as well
as digests. No retrospective baseline was reconstructed from the modified source.

Verification passes **1,091 package tests** (571 codemode, 75 MCP, 445 gateway),
including **206 catalog/discovery contracts**, with zero failures. Existing evaluation
gates, build/typecheck, focused lint, formatting, example, packed-consumer, and
standalone checks pass. Root `check` stops at the pre-existing repository-wide
lint failures after build/typecheck; later checks were run independently.

Nominal intent remains ambiguous, especially when a catalog exposes several different
subscription actions. Unrecognized topics, compound instructions, remote-callback
ambiguity, and incomplete primary descriptions remain limitations. Purpose hints do
not prove endpoint capabilities, authorize changes, create subscriptions, or enforce
privacy. The index retains additional small purpose metadata per tool; no new
capacity timings, memory improvements, or fix for the existing RSS guard failure
are claimed.

### Calendar-time update typo recovery

Eighteen separate development contracts recover time-editing alternatives for
misspelled appointment/calendar-event requests while guarding title-only updates,
cancellation, unrelated deployment/shipment objects, misleading endpoint names,
read-only or denied timing, timing in later sentences/read clauses, timing used as
input or topic, explicit operation exclusion, and original literal/exact-name behavior.
Both generic property updaters and directly described time edits are covered.

Previously, a typo-only candidate had to match the recognized operation exactly
and supply two lexical concept groups. A generic event updater advertised timing
edits but neither used a reschedule token nor had the same primary operation
category. Merely relaxing the operation mismatch would therefore still fail the
independent evidence threshold; merely lowering that threshold would admit
unrelated or non-time updaters. Neither blanket relaxation was implemented.

The kept correction changes only approximate-candidate eligibility. For a recognized
rescheduling request, an updater must advertise timing edits on its own calendar
object in the primary description and share a calendar subject with the query.
The positive time-edit declaration then counts as rescheduling action evidence
alongside the independent subject group. Generic update and directly refined
reschedule categories qualify only with that evidence and no explicit update/
reschedule exclusion. The description is cut at sentence/input/read-clause
boundaries, and supported denials, exclusions, or read-only wording conservatively
disable this exception. Names alone never supply the time-edit declaration.

The existing typo distance, vocabulary/correction limits, aliases, scoring weights,
ranking comparator, and original literal/substring eligibility do not change. No
general reschedule/update synonym or new spelling search was added. A generic
updater can become eligible without being promoted above the dedicated rescheduler.
The index retains a small declaration flag; it does not inspect schemas or prove
that endpoint parameters can change the requested time.

The correction was frozen after the new contracts, original evaluation gates,
typecheck, and focused lint passed. Development Recall@5/20 improves **99% → 100%**
at core/1,000-tool scale, with no per-query losses. Completed baseline reports were
reused after verifying their seven-file source fingerprint. The following are
reused regression comparisons, not newly blind or real-user accuracy evidence.

The same paired improvement holds for `rescedule meetng` in all seven original
catalog size/profile cases, including 50,000 competing tools:

| Metric                              | Before                     | After                                             |
| ----------------------------------- | -------------------------- | ------------------------------------------------- |
| Returned candidates                 | `meetings.reschedule` only | `meetings.reschedule`, **`meetings.updateEvent`** |
| Query Recall@5 / Recall@20          | 0.5 / 0.5                  | 1 / 1                                             |
| Query NDCG@5                        | 0.8262346571285599         | 1                                                 |
| Original-suite Recall@5 / Recall@20 | 99% / 99%                  | 99.5% / 99.5%                                     |
| Original-suite NDCG@5               | 0.9965246931425713         | 0.9982623465712857                                |
| Original-suite direct-first / Hit@5 | 100% / 100%                | 100% / 100%                                       |

Candidate counts increase **1 → 2** only for that supported query; every other
original query's top-20 rankings and match counts are unchanged. The added candidate
is the judged relevant alternative, not an unrelated updater or archived clone.
No query gains more irrelevant results within five. Original average Precision@5
improves **0.216 → 0.218**, while Irrelevant@5 stays **3.17** in background and **3.60**
in competing catalogs. The fixed-five precision denominator explains an improvement
despite unchanged returned irrelevant count on a formerly one-result query.

All **13 unchanged catalog cases** have no per-query NDCG, Recall@5, or Recall@20
losses. The reused fresh and focused communication sets retain their rankings,
counts, and 100% judged recall/first-hit metrics. Unsupported result counts and
match/no-match outcomes remain unchanged: **20/25 original, 14/16 fresh, and 6/6
communication** requests return matches. Fixed/supplementary complete result order
and candidate identities also remain unchanged; fixed directly relevant-first stays
**36/36**, NDCG **0.9964750102638384**, Recall@5/20 **1/1**. Labels, splits, and quality
gates are unchanged.

`overdu unpiad invoces` still misses `invoices.query`, retaining Recall@5/20 **0.5/0.5**.
This is the remaining original-suite alternative-retrieval gap and was not changed
during the frozen rescheduling step. The earlier café dictionary-fallback noise
tradeoff also remains. Perfect direct-first is not complete alternative retrieval,
unsupported-intent detection, or proof of capability.

The pre-edit seven-file fingerprint is
`72ce6f3ed2921bb72eb74524bf3499a9676c181d69c5752bf3ddf4b04febd78f`. A pre-edit
bundle supplies the fixed/supplementary comparator; saved stress reports were
verified against that source before reuse. The same seven-file manifest evaluates to
`bb7dadfcaf47708700cae2bb679ada7275c07e4435b6404340f4167288c83d07` after this change.
No new file was added to the fingerprint manifest.

Verification passes **1,109 package tests** (589 codemode, 75 MCP, 445 gateway),
including **224 catalog/discovery contracts**, with zero failures. Existing evaluation
gates, build/typecheck, focused lint, formatting, example, packed-consumer, and
standalone checks pass. Root `check` still stops at the pre-existing repository-wide
lint failures after build/typecheck; later checks run independently.

Conservative primary-clause recognition can still miss tools with indirect,
multi-sentence, or unfamiliar time-edit descriptions. Other compatible-operation
pairs, noncalendar scheduling, complex negation, and unadvertised capabilities
remain outside the exception. These bounded lexical hints are neither authorization
nor a guarantee that a later tool execution performs the edit. No new capacity
timings, memory improvement, or resolution of the existing RSS failure is claimed.

### Generic invoice-reader typo recovery

Twenty-five separate development contracts recover generic bill/invoice readers
from typo-only payment-state requests while protecting paid/unpaid direction,
negated completion, settlement synonyms, deadline-only queries, required filter
axes, conflicting fixed scopes, unrelated subjects, mutations, documentation,
misleading endpoint names, literal eligibility, exact names, and ambiguous object
corrections. Denied capabilities, exposed status/date fields, later-sentence claims,
saved filter names/examples, and history readers do not establish filter support.

The primary failure was the multi-concept eligibility check: corrected invoice
words matched the generic reader, but its filter description did not literally say
unpaid or overdue. This step adds bounded **filter-capability evidence**, not
payment-state synonyms, a lower general evidence threshold, or a new ranking boost.
The recognized query must be an invoice-state read, the candidate must have a read
operation and shared invoice/bill subject evidence, and its primary description
must advertise every requested state axis. Unknown actual parameter support is
not inferred from a schema, name, status/date output fields, or unrelated prose.

`search-payment.ts` models advertised filters as unspecified, completion, deadline,
or both. A direct primary read/query of bills/invoices using/with/by named filters
can declare payment/completion-status and due-date/payment-deadline axes. The
supported form bounds object modifiers and the filter phrase, requires the filter
noun to end that primary sentence, and rejects supported denials, examples, names,
references, instructional/history text, and conflicting or ambiguous fixed scopes.
An overdue-unpaid request needs both axes; a completion-only request needs status
filtering, and a not-overdue request need not imply either paid or unpaid.

That declaration contributes one additional concept alongside the shared invoice
group in the existing approximate-only evidence count. Existing operation checks,
payment preferences, spelling limits, retrieval aliases, weights, ranking, and
original literal/substring eligibility are unchanged. A generic paid-only reader
does not gain recovery for an unpaid request. Already eligible opposite-state
matches are retained with their existing ranking penalty, rather than silently
changing supported lexical behavior. This does not execute filters, inspect records,
calculate dates, move money, authorize actions, or prove endpoint capabilities.

Development also exposed existing spelling boundaries: `bilsl` can be equally near
`bill` and `bills`, and protected endings are not corrected. Recovery scenarios use
unambiguous misspellings; a separate ambiguous-object guard keeps uncertain text
from establishing a new state-filter scope. No spelling rule was broadened. A
deadline guard initially assumed that a past-deadline candidate should disappear;
the pre-edit snapshot proved it was already eligible, so the correct preservation
contract asserts the unchanged ranking instead of removing it. These are new
development guards, not altered validation labels or weaker repository gates.

The policy was frozen after all new contracts, existing evaluation gates, typecheck,
and focused lint passed. Matched development-query subsets retain perfect NDCG and
Recall@5/20, with unchanged candidate counts. A preliminary aggregate display used
the full-suite baseline against the development subset; the comparable same-query
summary was corrected and verified unchanged. Existing validation results remain
reused regression evidence, not newly blind or real-user accuracy measurements.

The only changed original query is `overdu unpiad invoces`. In all seven catalog
size/profile cases it now ranks **`invoices.listOverdue`, `invoices.query`** first
and second, rather than omitting the generic reader. Query Recall@5/20 improves
**0.5/0.5 → 1/1**, and NDCG@5 **0.8262346571285599 → 1**. At 50,000 competing tools,
the previous second result was an irrelevant archived-help clone; that clone now
falls behind the recovered reader.

| Original suite metric, all seven cases | Before             | After           |
| -------------------------------------- | ------------------ | --------------- |
| Directly relevant-first / Hit@5        | 100% / 100%        | 100% / 100%     |
| Recall@5 / Recall@20                   | 99.5% / 99.5%      | **100% / 100%** |
| NDCG@5                                 | 0.9982623465712857 | **1**           |
| Precision@5                            | 0.218              | 0.220           |
| Unsupported matches                    | 20/25              | 20/25           |

Every judged relevant original-suite alternative is now retrieved within five in
the ideal graded order at every tested size/profile, including 50,000 competing
tools. That is perfection on these reused synthetic judgments, not general search
accuracy or reliable capability/unsupported-request detection.

Only one candidate is added for the affected query: **1 → 2** in background catalogs,
and **1,998 → 1,999** at 50,000 competition. No irrelevant reader or archived clone
is newly retrieved by this correction. Average Irrelevant@5 stays **3.17** in
background catalogs and improves **3.60 → 3.59** in competition; no query returns
more irrelevant results within five. All other original-query top-20 rankings and
candidate counts are unchanged. Prior café dictionary-fallback noise remains.

Across all **13 unchanged cases**, there are no per-query NDCG, Recall@5, or
Recall@20 regressions. The reused fresh and communication sets retain all rankings,
counts, and metrics. Individual unsupported counts and match/no-match outcomes
remain unchanged: **20/25 original, 14/16 fresh, 6/6 communication** requests return
matches. Fixed/supplementary complete rankings and candidate identities also remain
unchanged: fixed directly relevant-first **36/36**, NDCG **0.9964750102638384**, and
Recall@5/20 **1/1**. Secondary fixed-corpus invoice/scheduling ordering gaps are not
claimed solved. All fixtures, labels, splits, and quality gates are unchanged.

The pre-edit seven-file fingerprint is
`bb7dadfcaf47708700cae2bb679ada7275c07e4435b6404340f4167288c83d07`. A pre-edit
bundle supplies the fixed/supplementary comparator, and completed stress reports
were verified against their source before reuse. The unchanged seven-file manifest
now evaluates to
`799190359d48cb806b23bf7d773ab39a5ad12adfdac6fb3a084cf60edd956ff6`.

Verification passes **1,134 package tests** (614 codemode, 75 MCP, 445 gateway),
including **249 catalog/discovery contracts**, with zero failures. Existing evaluation
gates, build/typecheck, focused lint, formatting, example, packed-consumer, and
standalone checks pass. Root `check` remains blocked by pre-existing repository-wide
lint failures after build/typecheck; later checks run independently.

Conservative description syntax can miss valid tools with indirect or unfamiliar
filter declarations, extra prose, additional object modifiers, or filter terms not
recognized here. Ambiguous corrections remain conservative. The index retains a
small filter-declaration value per tool; no new capacity timing, memory improvement,
real-user accuracy, authorization guarantee, or fix for the existing RSS limitation
is claimed.

### Invoice-object secondary ranking

Twenty-one new development contracts distinguish primary invoice/bill records from
generic supplier profiles, associated payments, aggregate totals, history, templates,
status fields, and nonreading endpoints. They cover neutral nominal/plural queries,
hyphenated/list forms, opaque collection endpoint names, single-item fallbacks,
misleading names and later references, mixed invoice/payment requests, exact names,
and explicit state, mutation, single-record, and documentation requests.

The kept rule is a bounded output-granularity preference, not an eligibility change.
For a recognized neutral plural/list invoice request, primary collection readers
rank before single-invoice readers, which remain ahead of related or unclassified
output. The primary description must identify a read-like action on invoices/bills
or their records. Names, linked invoice identifiers in profiles, associated invoices
in payment lists, and subsequent sentences do not establish that output. Totals,
history, templates, fields, and mixed-object heads do not count as whole invoices.
Query and description recognition share a conservative noun-head grammar with a
bounded modifier list; unfamiliar syntax remains unclassified, not incapable.

The preference follows existing audience/state policies and precedes nominal
coverage/name boosts. It does not run for recognized payment states, mutations,
communication, documentation, mixed objects, or explicit single-item requests.
It does not equate unpaid and overdue, add aliases, filter candidates, change
public metadata/API shapes, or prove invoice-filter/identifier parameter support.
No records are read during ranking, and no authorization follows from the output hint.

The first development run reproduced the secondary errors and exposed a separate
broader ambiguity: with totals/history/profile/payment competitors together,
`read supplier payments associated with invoices` still ranks invoice history ahead
of the payment reader. That pre-existing ordering is verified unchanged before/after
this correction. Primary-payment behavior is guarded against invoice collections in
an isolated pair, but general payment/history routing is not claimed solved. The
broader counterexample remains explicit rather than being reported as a passing
unchanged-suite judgment or repaired by expanding this frozen invoice-only policy.

The rule was frozen after all new contracts, existing evaluation gates, typecheck,
and focused lint passed. Matched development-query metrics, top-20 rankings, and
candidate counts remain unchanged. Existing datasets are reused regression evidence,
not newly blind validation or real-user accuracy estimates. Labels, splits, and gates
were not changed.

Paired fixed-corpus results:

| Query                        | Before NDCG@5      | After NDCG@5 | New leading order                                                        |
| ---------------------------- | ------------------ | ------------ | ------------------------------------------------------------------------ |
| `customer invoices`          | 0.9726097514324383 | **1**        | `billing.listInvoices`, `billing.listOverdue`, `billing.getInvoice`      |
| `CUSTOMER invoices customer` | 0.9726097514324383 | **1**        | Same invoice-reader order                                                |
| `list-invoices`              | 0.9639404333166532 | **1**        | `billing.listInvoices`, `billing.listOverdue`, then `billing.getInvoice` |

Previously the first two queries placed `billing.listCustomers` and
`billing.listPayments` ahead of `billing.listOverdue`. The list-only query placed
the unjudged single-invoice getter ahead of the useful collection alternative.
All three now have the ideal graded order under their unchanged judgments. This is
the complete list of changed fixed/supplementary rankings.

Fixed NDCG@5 improves **0.9964750102638384 → 0.998998345369907**. Directly relevant-
first stays **36/36**, Recall@5/20 stays **1/1**, Precision@5 stays **0.2666666666666667**,
and average Irrelevant@5 stays **2.4166666666666665**. Candidates are reordered, not
removed; the profile/payment matches can still appear lower within five. No fixed
query loses NDCG or recall or gains returned irrelevant results within five. The
remaining fixed NDCG gap is `schedule event attendees`, at **0.9639404333166532**;
its calendar listing still precedes the judged useful availability alternative.

All **13 unchanged stress cases** retain every query's top-20 rankings, candidate
counts, NDCG, Recall@5/20, Precision@5, and Irrelevant@5. The original suite remains
100% directly relevant-first, Hit@5, judged Recall@5/20, and NDCG at all tested
sizes/profiles, including 50,000 competing tools. Reused fresh and communication
supported-query metrics remain perfect under their judgments. No per-query losses
occur across fixed/supplementary or stress comparisons. Full fixed/supplementary
candidate identity sets are unchanged, as are every unsupported result count and
match/no-match outcome: **20/25 original, 14/16 fresh, 6/6 communication** requests
still return matches. Perfect supported-query synthetic scores are not reliable
unsupported detection or generally correct intent understanding.

The pre-edit seven-file fingerprint is
`799190359d48cb806b23bf7d773ab39a5ad12adfdac6fb3a084cf60edd956ff6`. A pre-edit
bundle supplies the fixed/supplementary comparator; completed stress reports were
verified against that source before reuse. The unchanged seven-file manifest now
evaluates to
`12c1c1a1e16ace00105e2e0c724dd948c95fa7287a19becce229141e4d93343e`.

Verification passes **1,155 package tests** (635 codemode, 75 MCP, 445 gateway),
including **270 catalog/discovery contracts**, with zero failures. Existing evaluation
gates, build/typecheck, focused lint, formatting, example, packed-consumer, and
standalone checks pass. Root `check` still stops at pre-existing repository-wide
lint failures after build/typecheck; later checks run independently.

This adds a small output-kind value per indexed tool, not a performance optimization.
Compound requests, domain-specific invoice variants, unfamiliar descriptions, and
ambiguous collection/item needs remain limitations. The earlier café fallback-noise
tradeoff, payment/history development counterexample, and weak unsupported outcomes
remain. No real-user accuracy, actual record/filter support, new capacity timings,
or fix for the existing RSS guard failure is claimed.

## Capacity and bounded execution

`scripts/search-benchmark.ts` runs each fixed scenario in a fresh child with a
120-second parent watchdog. The parent can kill CPU-bound work even if the child
cannot run its timers. It continues independent cases after a failed child and exits
nonzero if any case fails or times out. Search accuracy cases use the same watchdog.

Performance cases cover 100, 1,000, 10,000, and 50,000 short-description tools, plus
1,000 long-description tools (~2,346 characters each). They record:

- Index build time, approximate post-GC retained heap, and process peak RSS.
- First invocation of each query string, then 20 warmups and 200 timed calls,
  reporting median/p95/p99. First-invocation timings are not independent cold-engine
  trials: later query strings run after earlier workloads in that same child.
- Exact names, intent, plurals, all-tools-match, no matches, 128 repeated query terms,
  and 64 distinct unmatched query terms.
- Default five-preview discovery, total count, next offset, and response size.
- A timer blocked by 16 consecutive searches and 32 queued timer-dispatched searches,
  including queue and completion latency. This is **not parallel CPU work or real
  gateway/network request load**; it exposes synchronous host queueing.
- Three temporary rebuilds while retaining the original catalog, with post-GC heap/RSS
  samples. These measurements do not prove leak freedom or complete memory recovery.

The benchmark checks RSS against **1 GiB at phase boundaries**. This is not a hard
OS memory limit: an individual phase can temporarily exceed it before a check runs.
It emits indexing/query/memory checkpoints before failures so partial measurements
survive a stopped case. `maxRSS` includes input metadata, transient allocations,
runtime, and rebuilds; retained heap excludes input allocation and native memory.

### Recorded performance result

Same machine/runtime, sequential scenarios with no other benchmark running:

| Tools / descriptions | Build ms | Broad search median / p99 ms | Peak RSS MiB     | Outcome              |
| -------------------- | -------- | ---------------------------- | ---------------- | -------------------- |
| 100 / short          | 3.21     | 0.017 / 0.036                | 26.7             | completed            |
| 1,000 / short        | 5.89     | 0.187 / 0.403                | 44.5             | completed            |
| 10,000 / short       | 41.09    | 2.503 / 3.924                | 260.9            | completed            |
| 50,000 / short       | 174.25   | 22.909 / 28.459              | at least 1,050.7 | stopped at RSS guard |
| 1,000 / long         | 42.01    | 0.201 / 0.471                | 91.7             | completed            |

At 1,000 short-description tools, a 64-distinct-term unmatched query costs **2.03 ms
median**, versus **0.149 ms** for `customer invoices`. At 10,000 tools, those medians
are **21.05 ms** versus **1.82 ms**. Query length matters even when there are no matches.

At 10,000 tools, 16 consecutive broad searches delayed the timer by **38.3 ms**;
the 32-search queued burst completed at **41.2 ms median / 79.2 ms p99** including
queueing. Rebuild heap samples at that size were non-flat; no claim of complete
recovery or absence of leaks is made.

The 50,000-tool case exceeded the guard after repeated broad searches, at
**1,101,759,976 RSS bytes**. It did not complete later query, discovery, burst, or
rebuild phases. The command intentionally exited nonzero; the remaining 1,000-tool
long-description child still completed. This is a capacity warning for this workload,
not proof of a leak or a universal 50,000-tool limit. No limits or algorithms were
changed to conceal it. Timings and memory high-water marks vary across machines/runs.
