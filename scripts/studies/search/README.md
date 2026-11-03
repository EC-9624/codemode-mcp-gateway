# Archived search experiments

These are historical investigations, not maintained production-quality gates or
prerequisites for using BM25. The two maintained commands are now:

```sh
bun run bench:search
bun run eval:search
```

See the [current benchmark guide](../../../docs/search-benchmarks.md).
Archived runners are not executed by normal package checks, but their TypeScript
sources remain included in the workspace's static checks.

## Retained entry points

Use `bun --conditions=development run scripts/studies/search/<file>` for a runner.

| File                         | Purpose                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| `search-evaluation.ts`       | Original synthetic relevance comparison and unchanged quality thresholds |
| `search-stress.ts`           | Domain-family synthetic scenarios, scale/competition diagnostics         |
| `search-discovery.ts`        | Text-protocol model-discovery experiment; no target execution            |
| `verify-search-discovery.ts` | Scripted checks used by the text runner's `--verify` mode                |
| `search-native.ts`           | Native MCP model-discovery pilot; no live model batch was run            |
| `verify-search-native.ts`    | Scripted checks used by the native runner's `--verify` mode              |
| `search-native-snapshot.ts`  | Explicit network acquisition of the pinned Maps/Slack metadata           |

Original fixtures, judgments, baseline artifacts, licenses, and supporting modules
remain at `scripts/fixtures/` and `scripts/support/` so source provenance and shared
comparison inputs are preserved. They are not dependencies of production packages.
The previous domain-specific ranker and its unchanged tests remain in
`scripts/fixtures/search-legacy/`.

The synthetic runners still evaluate the current public catalog API; they do not
reproduce the recorded historical ranker automatically. Their original thresholds
are unchanged and may fail. To check the preserved heuristic implementation itself:

```sh
bun --conditions=development test scripts/fixtures/search-legacy/contracts.test.ts
```

## Model safety and historical evidence

Archiving does **not** authorize any new model run or waive its approval gates.
Both model runners default to zero-model plans. `--verify` uses scripted/native
wire checks with no model calls. Live runs still require explicit model selection,
fresh bounded usage authorization, and all original preflight checks. Do not reuse
the earlier subscription allowance. No model run is part of this cleanup.

The native pilot continues to compare **frozen historical candidates**, not the
new production BM25. Do not report its verification as current retrieval accuracy.
Use a new design/approval if agent-level evaluation is resumed later.

The [synthetic evaluation](../../../docs/search-evaluation.md),
[stress study](../../../docs/search-stress.md),
[text-protocol experiment](../../../docs/search-discovery.md), and
[native preparation](../../../docs/search-native.md) are historical documents.
Their former root command aliases have been removed; use the explicit paths above.
Measurement files under `docs/measurements/` are unchanged. Source fingerprints in
old reports identify the sources before this relocation; moving the runners changes
their own hashes without changing the frozen ranker ports, datasets, or labels.
