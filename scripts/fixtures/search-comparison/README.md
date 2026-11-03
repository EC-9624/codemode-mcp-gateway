# Real-metadata search pilot

These are fixed inputs for the offline relevance comparison, not an accuracy
acceptance gate. The maintained runner compares current production BM25 with a
frozen gateway candidate and fixed Pi/OpenCode-style rankers. It never starts
servers or invokes target tools. Historical reports measure only the original
three candidates, not the new BM25 implementation.

## Run

```sh
bun run eval:search --verify       # integrity + mechanical ranker contracts only
bun run eval:search                # Git + GitHub, already inspected regression evidence
bun run eval:search --development  # Git only
```

Redirect JSON Lines outside the checkout to retain evidence. Reports contain source
and fixture hashes, full top-20 rankings, candidate counts, per-query metrics, paired
differences against current BM25, per-catalog/formulation summaries, family-macro
metrics, setup time, median/p95 from five warm query samples, and whole-process peak RSS. Quality
differences are reported, not forced to favor a candidate.

## Frozen inputs

- **Git / development:** all 12 tools in `src/git/tests/snapshots/list_tools.json`,
  `modelcontextprotocol/servers@194cc86e3ae6400958555bd4116849d822d69263`.
- **GitHub / held out from ranking inspection:** 128 canonical tool definitions in
  `pkg/github/__toolsnaps__/*.snap`,
  `github/github-mcp-server@f2a07cd13243ea9773a0ef42692e5b0e156f0951`.
  A definition is canonical when its filename is its tool name plus `.snap`.
  Thirteen output/variant snapshots are omitted and explicitly listed in the manifest.
  This is the available snapshot library, not a claim that all feature/toolsets are
  enabled on a particular deployed GitHub server.
- Original names, descriptions, and input schemas are preserved in `catalogs.json`;
  source paths, revisions, raw-file SHA-256 digests, and licensing are recorded.
- `queries.ts` contains 29 authored tasks, each with a full request and a concise,
  human-authored discovery formulation: **58 queries**, not 58 independent tasks.
  Ten supported/two unsupported development tasks; fourteen supported/three
  unsupported held-out tasks. Labels/rationales were written before viewing rankings.
  These are not captured real-user requests or measured model-generated rewrites.

The two catalogs come from different organizations and use disjoint task-family
IDs. They still share developer terminology and operations. This small convenience
sample is not broad provider/domain coverage or a statistically independent
real-user study. Once inspected, the held-out set is regression evidence; do not
keep tuning against it while calling it blind validation. Human relevance judgments
need independent review. Unlabelled tools are treated as nonrelevant, which can
overstate noise and undercount useful alternatives.

## Candidates and metadata controls

1. **current-bm25:** the public `ToolCatalog` API from `@codemode-mcp-gateway/mcp`.
   Current ranking sources are fingerprinted in each report separately from the
   frozen artifact. No scoring rules or judgments are changed by this runner.
2. **gateway-frozen:** the already captured pre-scheduling bundle, with seven-file
   source fingerprint
   `12c1c1a1e16ace00105e2e0c724dd948c95fa7287a19becce229141e4d93343e`.
   Artifact SHA-256:
   `6867328f48f2d540142d58b53d37e79e2f7c8f738d49e19e2296c300488a6f76`.
   `gateway-baseline.txt` is immutable executable evaluation data, imported only
   after validating that exact digest. It has no imports or tool implementations.
   Its earlier source fingerprint was verified against completed baseline reports.
   This is a historical candidate, not current production search.
3. **pi-style:** port of Pi's field-weighted BM25, exact-name/suffix preference,
   coverage-first ordering, Unicode segmentation, stemming, and namespace weighting.
   Source: `earendil-works/pi@c9f4c7b9fcd0f3e6b5bbc35c7c9b6cda35580eb8`,
   `packages/coding-agent/src/extensions/tool-search/tool.ts`.
4. **opencode-style:** port of exact-path lookup and weighted lexical ranking.
   Source: `anomalyco/opencode@0b211e7d994d370288cb59b551dbd2c61596dbec`,
   `packages/codemode/src/tool-runtime.ts`.

The ports keep upstream scoring constants and candidate order, returning all
matches rather than upstream default limits so Recall@20/counts are comparable.
They are not complete product integrations: names stay as supplied in the raw
snapshots; namespace scoping is controlled by this runner, not product-specific
name adapters. Empty-query browse and expression parsing are not evaluated here.

The **text** track supplies identical original names/descriptions to all candidates;
current BM25 receives no schema in this ablation.
The **enriched** track additionally makes namespace names and input property
names/descriptions available: Pi recursively reads schemas, OpenCode uses top-level
properties, and the frozen gateway receives a text-append adapter. Current BM25
receives original input schemas via its actual public API, without appending
namespace text or projecting schemas through a benchmark-specific adapter. Original metadata
is not overwritten. This tests metadata availability plus each strategy's projection,
not a pure identical-field weighting experiment. Production BM25 also indexes
advertised schema titles/string enum values; the fixed alternatives keep their
original projections. No credentials or private metadata are added.

**catalog-local** is an oracle-scoped control; **mixed** searches all 140 original
tools, without synthetic clones. Every algorithm receives the same ordered
candidates in a scope. Unsupported tasks are scored separately from supported
ranking; returning candidates is not proof that a ranker authorized or selected one.

Timing is descriptive, not a performance acceptance benchmark: the gateway builds
its index up front, Pi retains upstream query-time indexing, and OpenCode prepares
its lexical fields up front. Runs share a process, order is fixed, no provider token
cost is measured, and peak RSS is not attributed to an individual ranker. Do not
compare these timings to isolated 50k-tool capacity benchmarks.

## Verification and acquisition

Mechanical checks cover exact names, coverage versus name weighting, schema and
namespace indexing, empty/no-match boundaries, metric calculations, dataset name
integrity, disjoint families, stable repeated rankings, and candidate uniqueness.
During implementation, full candidate order was also compared with the pinned
upstream ranking source in **232 checks** (both formulations/tracks, both catalogs),
without displaying relevance scores or held-out rankings. All passed. Upstream
source digests were Pi `27f675348b17878ae91a50947198ea9fedffb16d12cbd963cec9dcf8aae5bbc2`
and OpenCode `211e216aa168bda1dabe583979e74db6dd075b1ff535bc11dcd9eec084514f8e`.

Normal evaluation is fully offline. The separate acquisition command downloads
only pinned public JSON/text and preserves original tool metadata:

```sh
bun run scripts/search-comparison-snapshot.ts scripts/fixtures/search-comparison/gateway-baseline.txt
bunx --no-install oxfmt --write scripts/fixtures/search-comparison/catalogs.json
```

It requires the existing baseline artifact's exact digest; it cannot silently
substitute a rebuilt production candidate. Acquisition uses GitHub HTTP endpoints
and may be rate-limited. It is not part of normal tests, builds, or installation.

Upstream notices are retained in `LICENSE-reference.txt`, `LICENSE-github.txt`,
`LICENSE-pi.txt`, and `LICENSE-opencode.txt`. The reference repository is undergoing
an Apache-2.0/MIT licensing transition; its full upstream notice is retained rather
than assuming all contributions are MIT. The Pi and OpenCode ports are derived
from their respective MIT-licensed source; the gateway snapshot is this project's MIT code.

## Decision boundary

Report per-query tradeoffs without tuning the production ranker to this set.
Broader accuracy claims require independently reviewed labels and nondeveloper
catalogs. Agent-level selection/cost is not measured by this offline comparison.
The separate model harnesses are archived, with their original approval gates.

The [initial results](../../../docs/search-comparison.md) retain both wins and losses.
