# Repository scripts

## Everyday use

```sh
bun run install:gw          # Build + install ~/.local/bin/gw; no setup or service startup
bun run install:gw --force  # Explicitly replace an installed file/symlink
bun run gw                 # Source CLI
bun run check              # Full source, package, and standalone checks
```

Install dependencies first with `bun install --frozen-lockfile --ignore-scripts`.
Installation changes only the executable. Run `gw setup` separately and configure
upstreams, clients, PATH, and process supervision yourself. Builds/installations
within one checkout should run serially.

## Build and artifact checks

- `build-codemode-runtime.ts` bundles the patched QuickJS SDK for package consumers.
- `build-standalone.ts` embeds the runtime, version, workers, and WASM into `dist/gw`.
- `install-gw.ts` runs that build and publishes the executable in the user's bin directory.
- `verify-packages.ts` checks fresh tarballs, public exports, declarations, and installed consumers.
- `verify-standalone.ts` checks the binary outside the checkout with an empty PATH.
- `verify-clean-packages.ts` checks a frozen clean-source install, runs `install:gw`
  in an isolated HOME, then removes its build tree before probing the installed app.

These checks protect different boundaries; they are not installation prerequisites.

## Examples

Runnable demos live in each package's `examples/`, with the shared synthetic
upstream under `examples/shared/`. Root `example`, `example:mcp`, and `example:server`
forward to the owning package. `example:http` connects to an already-running gateway;
`example:notion` remains an explicitly authorized real-account workflow. The
[example index](../examples/README.md) lists commands and expected outcomes.

## Optional diagnostics

Production search is generic BM25 over runtime MCP listings, owned by
`packages/mcp`. Keep two optional search diagnostics, separate from normal tests:

```sh
bun run eval:search --verify  # Offline integrity and ranker-contract checks
bun run eval:search           # Current BM25 versus fixed baselines, both real catalogs
bun run bench:search          # Current catalog/discovery performance and capacity
```

The relevance comparison uses 140 pinned Git/GitHub definitions and 29 unchanged
authored tasks, each with request/concise-query formulations. It includes the
current production BM25 through MCP's public API, plus the frozen historical gateway,
Pi-style BM25, and OpenCode-style lexical baselines. Per-query results, paired
differences, and failures are reported without requiring BM25 to win. The previously
inspected dataset is regression evidence, not blind validation or real-user accuracy.
`--development` selects only Git; the former `--heldout` flag is a legacy alias for
the default full run. Neither command invokes models or target tools.

`bun run bench:search` measures real catalog/discovery search with synthetic
100/1,000/10,000/50,000-tool catalogs and a 1,000-tool long-description scenario.
It reports first-call/warm median/p95/p99 latency, retained heap/peak RSS, queued
bursts, event-loop stalls, rebuild samples, and discovery page size. Each case has
an isolated child and 120-second watchdog. The benchmark has a 1 GiB phase-boundary
RSS guard, not machine-specific latency gates; it exits nonzero on budget failures
and retains partial results. Both maintained diagnostics emit JSON Lines and
fingerprint the current MCP ranking source. See the [benchmark guide](../docs/search-benchmarks.md).

Domain-specific synthetic suites and text/native model harnesses are
[archived under `studies/search/`](studies/search/README.md). Their original
judgments, thresholds, approval gates, fixtures, and measurements are retained;
their former root command aliases are removed.

Execution/memory/concurrency/reliability baselines, gateway soak, HTTP-idle probes,
scripted agent validation, and the stdio observer remain opt-in. Their fixtures
and helpers stay with them. None runs during installation or routine `check`.
`validate:models --approve-model-calls` additionally requires explicit approval
and may incur provider charges.

[Historical studies](studies/README.md) are archived separately, with their original
measurement evidence retained. They are not current acceptance checks.
