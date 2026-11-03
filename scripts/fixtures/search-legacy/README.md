# Historical domain-specific search

This is the previous, superseded heuristic ranker and its unchanged contract suite,
retained so the earlier work and its evidence are not discarded. It is not imported
by any package and does not ship in published artifacts.

```sh
bun --conditions=development test scripts/fixtures/search-legacy/contracts.test.ts
```

Production discovery now belongs to `@codemode-mcp-gateway/mcp` and uses BM25 over
advertised metadata. Invoice/payment, webhook, scheduling, audience, operation, and
hand-authored synonym/typo interpretations here are **not production guarantees**.
These tests check this legacy implementation only; their results must not be
reported as tests of the new BM25 policy. Existing benchmark judgments and frozen
comparison artifacts remain unchanged.
