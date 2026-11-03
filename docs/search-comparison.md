# Search generalization pilot: real MCP metadata

> **Historical results.** Tables below describe the original three frozen candidates,
> not current production BM25. The maintained [offline comparison](search-benchmarks.md)
> now includes current BM25 and defaults to both previously inspected catalogs.
> Former `eval:search:compare` commands below are historical; use `bun run eval:search`.

## Outcome

The frozen gateway's near-perfect scores on repeatedly inspected synthetic suites
did **not** carry over to these unfamiliar real tool descriptions. A simpler
Pi-style ranker performed better on this pilot, but query formulation mattered
substantially, schema enrichment had mixed effects, and no candidate reliably
abstained on unsupported requests. **No production ranker was replaced or tuned.**

These are **authored tasks over real metadata**, not real-user traffic, measured
agent success, or broad production accuracy. The sample has only two catalogs.

## Reproduce

```sh
bun run eval:search:compare --verify
bun run eval:search:compare             # development only
bun run eval:search:compare --heldout   # also evaluates GitHub; now inspected evidence
```

Commands are offline, make no model/provider calls, and cannot invoke target tools.
They emit JSON Lines with per-query top-20 results, metrics, candidate counts, and
paired differences. Keep the output when comparing candidates; do not reduce the
decision to a single aggregate or tune until this set is perfect.

[Fixture/design details](../scripts/fixtures/search-comparison/README.md) document
the ports, source revisions, extraction, licenses, metadata projections, and limits.

## Frozen experiment

- **Development:** 12 real reference Git tools; ten supported/two unsupported tasks.
- **Held out from ranking inspection:** 128 canonical GitHub MCP tool snapshots;
  fourteen supported/three unsupported tasks. Thirteen output/variant snapshots
  were explicitly excluded, not selected based on retrieval performance.
- Each task has a full request and a concise **human-authored discovery query**.
  These are paired formulations, not independent samples or model-generated rewrites.
- Same original names/descriptions and candidate order for all three rankers in the
  **text** track. **Enriched** additionally exposes schema/namespace metadata through
  each strategy's projection; gateway enrichment is an evaluation-only text adapter.
- **Catalog-local** supplies the correct server as an oracle control. **Mixed**
  searches all 140 original tools, with no distractor clones.
- Candidates: verified pre-scheduling gateway bundle, pinned Pi-style BM25 port,
  pinned OpenCode-style lexical port. No invoice/calendar/webhook rules were added.
- Policies, queries, and judgments were frozen before inspecting held-out quality.
  Mechanical parity checks matched the upstream rankers in 232 full-order comparisons.
  Both source algorithms and all scoring constants were left unchanged after results.

## Held-out results: identical name/description metadata

These are **mixed-catalog GitHub results**, averaged over fourteen supported tasks
per formulation. Recall is macro-averaged per query, not a percentage of all tools.

| Input                    | Ranker         |     NDCG@5 |   Recall@5 |  Recall@20 | Direct first |
| ------------------------ | -------------- | ---------: | ---------: | ---------: | -----------: |
| Full request             | Frozen gateway |     0.4395 |     42.86% |     75.00% |         6/14 |
| Full request             | OpenCode-style |     0.5751 |     60.71% |     89.29% |         7/14 |
| Full request             | Pi-style       | **0.7524** | **82.14%** | **92.86%** |     **9/14** |
| Authored discovery query | Frozen gateway |     0.9440 |     92.86% |     96.43% |        13/14 |
| Authored discovery query | OpenCode-style |     0.9449 |     92.86% |   **100%** |        13/14 |
| Authored discovery query | Pi-style       | **0.9712** |     92.86% |   **100%** |    **14/14** |

Catalog-local full-request results have the same aggregates here. Authored-query
NDCG is 0.9449 for gateway, 0.9462 for OpenCode-style, and 0.9712 for Pi-style.
Oracle scoping therefore did not resolve the principal full-request failures.

For full requests in the text/mixed track, relative to the gateway:

- **Pi-style:** six task NDCG wins, one loss, seven ties. No Recall@5 loss, but one
  Recall@20 loss (`issue-labels`). The NDCG loss is `merge-pr`.
- **OpenCode-style:** four task NDCG wins, two losses, eight ties. Recall@5 loses
  `identity`; Recall@20 loses `issue-labels` and `identity`.
- With concise discovery queries, Pi-style has two NDCG wins and no losses;
  OpenCode-style has two wins and one loss. Neither loses Recall@5/20 there.

These losses are retained. No labels or old quality gates were changed to favor a
candidate, and a better aggregate does not mean universal dominance.

### What the failures look like

For the full request about finding sign-in failure bug reports:

- Gateway text ranks `update_pull_request_branch` first; `search_issues` is outside five.
- OpenCode-style text also misses `search_issues` within five.
- Pi-style text ranks **`search_issues` first**.

For an explicit request to merge an approved pull request:

- Gateway text ranks **`merge_pull_request` first**.
- Both simpler text rankers put `update_pull_request_branch` first and the merge
  endpoint second. This is a real regression under the unchanged judgment.

The experiment therefore supports testing simpler general retrieval, not replacing
all existing behavior without reviewing the tradeoffs.

## Schema enrichment is not a free improvement

| Input          | Ranker         | NDCG@5 text → enriched | Recall@5 text → enriched | Recall@20 text → enriched |
| -------------- | -------------- | ---------------------: | -----------------------: | ------------------------: |
| Full request   | Frozen gateway |        0.4395 → 0.4471 |          42.86% → 46.43% |           75.00% → 78.57% |
| Full request   | OpenCode-style |        0.5751 → 0.5751 |          60.71% → 60.71% |           89.29% → 89.29% |
| Full request   | Pi-style       |    **0.7524 → 0.6522** |      **82.14% → 78.57%** |             92.86% → 100% |
| Authored query | Frozen gateway |        0.9440 → 0.9547 |          92.86% → 96.43% |           96.43% → 96.43% |
| Authored query | OpenCode-style |        0.9449 → 0.9525 |          92.86% → 96.43% |               100% → 100% |
| Authored query | Pi-style       |        0.9712 → 0.9948 |            92.86% → 100% |               100% → 100% |

For Pi-style full requests, enrichment moves the correct merge endpoint outside
five and makes listing notifications outrank marking them read. The issue-search
endpoint also moves from first to third. Schema descriptions introduce retrieval
evidence but also generic vocabulary and misleading overlap; no weighting adjustment
was made after observing this.

The enriched track is not a pure same-field-weight comparison: Pi recursively walks
properties, OpenCode indexes top-level properties, and the frozen gateway gets
appended text. It does **not** establish that production should indiscriminately
append schemas to descriptions.

## Noise, unsupported requests, and timing

All rankers return candidates for **all three unsupported held-out tasks**, in both
tracks and formulations. The two unsupported development tasks also return matches.
No candidate-count/score threshold was tuned to turn those results into abstentions.
Returning candidates is not equivalent to an agent selecting or executing one.

For held-out full requests with text metadata, average nonrelevant results within
five are gateway **4.50**, OpenCode-style **4.29**, and Pi-style **4.07**. Mean
candidate counts across all seventeen held-out tasks are **121.12**, **118.41**,
and **61.06**, respectively. Judgments treat unlabelled tools as nonrelevant; an
independent review may identify additional useful alternatives, so these are not
definitive false-positive measurements.

Timing/setup and whole-process RSS are recorded in the JSON Lines. This is not an
isolated performance study: Pi preserves upstream query-time indexing, the gateway
indexes up front, runs use a fixed order, and host load can vary. No cost/token or
per-ranker memory advantage is claimed. No 50k capacity benchmark was rerun.

## Implications and next decision

1. **Keep search a retrieval aid.** These results do not justify embedding more
   domain-specific interpretation in the deterministic ranker.
2. **Test agent discovery next.** Concise authored queries helped dramatically,
   but we have not shown that an agent generates them, refines failed searches,
   inspects schemas, or chooses correctly. The [controlled discovery harness](search-discovery.md)
   now supports this next measurement; its local checks are not model-accuracy
   evidence. An authorized Luna pilot is now [recorded](search-discovery.md#corrected-luna-pilot-completed):
   the three strategies score 5/6, 5/6, and 4/6, with three failures before retrieval.
   It does not establish a ranking winner. Further model runs remain opt-in.
3. **Review labels and expand providers.** Git/GitHub share developer vocabulary;
   add fresh nondeveloper catalogs and independent judgments before selecting a
   replacement. The now-inspected GitHub set is regression evidence, not a fresh holdout.
4. **Pi-style is a promising candidate, not a shipped winner.** Retain its observed
   failures, measure small generic alternatives/ablations, and do not chase this
   pilot's last decimal. The unfinished scheduling patch remains untouched.

## Evidence and verification

Final input hashes and the recorded execution are retained in the generated reports:

- `search-real-pilot-development-final.jsonl`
- `search-real-pilot-heldout-final.jsonl`

They were written under the session's approved OpenCode temporary directory; rerun
the commands above with stdout redirected to a location you retain. The snapshot,
queries, and source ports are included in the working tree, so evaluation does
not depend on those temporary reports or on current upstream servers.

The full run completes **696 query/configuration evaluations** and **464 paired
comparisons**. Five repeated queries per evaluation assert deterministic order.
Development-query rankings, candidate counts, and metrics match between development
and full runs. Fixture formatting changed bytes only; original metadata and every
ranking/metric were verified unchanged afterward. No candidate was tuned between
these executions.

| Input            | SHA-256                                                            |
| ---------------- | ------------------------------------------------------------------ |
| Catalog snapshot | `826efbdd87c2c6556c13c867cec84f899fa0d4bc3daef62116fcf838c32f0c2d` |
| Tasks/judgments  | `aa14d87e747596c438ee7f34ddea711e6bec4f627d632b852bd5a897d07f0a5a` |
| Comparison ports | `afc91339d2a6a3d56aa6351ff95dd6443769b07d1286840113956d6daebc84ff` |
| Runner           | `2b10e6a947b20dd84e84c7acf160e855c96fd012d66331a41a47afdf4b2ddf55` |

Verification: **1,175 package tests pass** (655 codemode, 75 MCP, 445 gateway), plus
typecheck, new-file lint/format checks, example, packed-consumer checks, and standalone
verification. Root `bun run check` still stops at pre-existing repository-wide lint
failures after build/typecheck. Repository-wide formatting also flags three pre-existing
unfinished scheduling files; they were not reformatted or otherwise modified here.
There are no new test failures attributed to this comparison.
