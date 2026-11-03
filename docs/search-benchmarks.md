# Search benchmarks

Maintain two optional diagnostics, separate from normal package tests:

```sh
bun run eval:search --verify
bun run eval:search
bun run bench:search
```

Both use the current MCP package's public `ToolCatalog` API. Production packages
never import their fixtures. Neither command invokes target tools, opens upstream
connections, or calls a model. Save JSON output outside the checkout when comparing
revisions; each report fingerprints the current ranking sources.

## Offline relevance comparison

`scripts/search-comparison.ts` evaluates **current-bm25** against the unchanged
frozen gateway, Pi-style BM25, and OpenCode-style lexical baselines. It keeps the
existing 140 real Git/GitHub definitions, source revisions, licenses, 29 authored
tasks, and relevance judgments unchanged. Each task has full-request and concise
human-authored search formulations.

The default includes both catalogs: 58 queries × four candidates × two metadata
tracks × two scopes = **928 query/configuration evaluations**, not 928 independent
tasks. `--development` selects only Git; `--heldout` remains a legacy alias for the
default full run. The historically held-out GitHub set has already been inspected
and is now regression evidence, not a fresh blind test.

- **Text:** original names and descriptions; schemas are omitted from current BM25.
- **Enriched:** current BM25 receives original schemas through `ToolCatalog.create`,
  using its actual schema-text indexing. The fixed baselines keep their original
  projections: Pi walks nested fields, OpenCode uses top-level fields, and the old
  gateway gets an appended text adapter. Namespace metadata is not a separate
  production catalog field. This is not identical-field weighting across candidates.
- **Mixed:** searches all 140 tools, without clones.
- **Catalog-local:** supplies the correct catalog as an oracle-scoped control.

Reports include per-query top-20 results, NDCG/recall/noise, unsupported requests,
family-macro summaries, and paired differences **relative to current BM25**.
In paired rows, `delta` means the named candidate minus current BM25; a positive
NDCG delta favors that candidate. Quality differences and losses are retained,
not converted into a requirement that BM25 win. Integrity/mechanical failures
still reject the run.

`--verify` checks metric calculations, dataset integrity, fixed-baseline behavior,
and production BM25's exact-name/schema/no-match contracts without evaluating task
rankings. Setup/query timings are descriptive: runs share a process, fixed order,
and differing index lifecycles. Use the separate performance benchmark for capacity.

These are authored judgments over two developer-oriented catalogs, not real-user
dialogs, agent-selection success, or broad MCP accuracy. Returning candidates for
an unsupported request is not capability detection or authorization. Do not tune
the implementation or relabel tasks to eliminate observed failures.

See [fixture provenance and controls](../scripts/fixtures/search-comparison/README.md).

## Performance and capacity

`scripts/search-benchmark.ts` measures current catalog/discovery indexing time,
first/warm median/p95/p99 query latency, retained heap, peak RSS, queued bursts,
event-loop stalls, rebuilds, and compact page size.

The existing synthetic 100/1,000/10,000/50,000-tool catalogs and 1,000-tool
long-description case remain unchanged. Repeated synthetic metadata is appropriate
for repeatable load measurements, **not evidence of search relevance on real tools**.
Its seed corpus, queries, sample counts, and limits have not been tuned for BM25.

Each case runs in a fresh child with a **120-second watchdog** and the existing
**1 GiB phase-boundary RSS guard**. These are checks, not OS-enforced memory limits.
There are no machine-specific latency gates. Failure is nonzero and partial results
are retained; do not omit a failed 50k case or raise its limit to report a pass.
Bursts measure queued synchronous host work, not parallel search or network load.

Both current-source and fixture hashes identify a run. Compare like-for-like inputs,
runtime, and machine conditions before claiming a performance change. Older reports
measure older implementations and are not evidence for the current ranker.

## Recorded current baseline

The [measurement record](measurements/search-bm25.json) identifies the current
ranking source, unchanged fixtures, full-report digests, and per-query losses.
All 928 relevance evaluations completed. In mixed/enriched search over the
24 supported tasks:

| Candidate      | Full-request NDCG@5 | Full-request Recall@5 | Concise-query NDCG@5 | Concise-query Recall@5 |
| -------------- | ------------------: | --------------------: | -------------------: | ---------------------: |
| Current BM25   |              0.6663 |                79.17% |               0.9710 |                 96.53% |
| Frozen gateway |              0.3704 |                39.58% |               0.7797 |                 79.86% |
| OpenCode-style |              0.4243 |                47.92% |               0.7953 |                 88.19% |
| Pi-style       |              0.5812 |                70.83% |               0.9669 |                 98.61% |

These aggregates do not establish universal dominance. Current BM25 loses
`merge-pr` NDCG to frozen gateway/OpenCode on full requests, and `issue-reply` to
Pi in both formulations, among other retained losses. Every candidate returns
results for all five unsupported tasks. No rules or judgments were changed after
observing this run.

All five capacity cases completed under their unchanged guards. On this Bun 1.4.3,
Apple M3 Pro run, the 50k short-description case built in 226.9 ms, peaked at
709.5 MiB RSS, and its all-match query measured 22.08 ms median / 24.11 ms p95.
This is one synthetic workload on one machine, not a general capacity or latency
guarantee, nor a controlled speedup claim against historical reports.

## Archived experiments

Domain-specific synthetic relevance/stress suites and the text/native Luna
discovery harnesses are retained under
[`scripts/studies/search/`](../scripts/studies/search/README.md), off the root search
command surface. Their fixtures, original thresholds, frozen candidates, licenses,
and measurement files are preserved. Archiving did not run a model or authorize
future subscription usage.

The [old real-metadata results](search-comparison.md),
[synthetic measurements](search-evaluation.md), [stress history](search-stress.md),
[text-protocol results](search-discovery.md), and [native preparation](search-native.md)
are explicitly historical. They must not be presented as measurements of the
replacement BM25 policy.
