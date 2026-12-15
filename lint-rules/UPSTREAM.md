# Vendored anti-slop Oxlint plugin

- Source: https://github.com/dmmulroy/anti-slop
- Revision: `13909c9e07590f5a85d93c62712259fe14a883f7`.
- Copied source: `skills/install-anti-slop/assets/anti-slop/` at that revision.
- Installed path: `lint-rules/`; generic entry point: `index.ts`.
- All 38 bundled files were verified byte-for-byte using Git blob hashes against
  the pinned upstream tree before copying. No rule implementation was modified.
- Root `LICENSE` was copied from the same upstream revision. The nested
  `vendor/eslint-stylistic/LICENSE` and its `UPSTREAM.md` retain that dependency's
  license, source revision, and adapter provenance.

## Repository configuration

`@oxlint/plugins` is pinned to `1.87.0`, matching the installed Oxlint version.
Move both versions together when upgrading. The plugin is tooling only; it is
not imported by application packages or included in their published artifacts.
Oxlint and Oxfmt ignore `lint-rules/**` to preserve the upstream snapshot, and
also ignore `scripts/fixtures/search-legacy/**` to keep the frozen historical
search comparison fixture unchanged. The existing Stylistic plugin and native
rules remain in place (`typescript/consistent-type-imports` uses
`"separate-type-imports"`).

Nine generic rules are enabled at error severity in `.oxlintrc.json`, alongside
the existing native `oxc/no-accumulating-spread` rule:

- `no-array-filter-map`
- `no-reduce-accumulator-copy`
- `no-chained-type-assertions`
- `no-module-mocking`
- `no-object-parameters`
- `no-reflect-get`
- `no-shape-in-symbol-names`
- `no-widen-then-assert`
- `require-safety-comment-for-type-assertion`

Nine upstream generic rules are intentionally not enabled. Five are excluded
because `AGENTS.md` explicitly permits untyped boundaries and forbids banning
legitimate `unknown` and runtime validation merely to satisfy a preset:

- `no-runtime-typeof`
- `no-unknown-parameters`
- `no-unknown-returns`
- `no-unknown-type-aliases`
- `no-unsafe-dictionary-type`

Four additional rules are excluded due to concrete conflicts with existing
repository contracts and tooling:

- `require-readable-spacing`: overlaps and conflicts with the repository's
  existing `@stylistic/padding-line-between-statements` configuration.
- `no-conditional-empty-object-spread`: conflicts with TypeScript's
  `exactOptionalPropertyTypes: true`, where conditional
  `...(value === undefined ? {} : { key: value })` is the idiomatic,
  type-safe way to omit optional properties in immutable object literals.
- `no-known-value-widening`: conflicts with deliberate `unknown` and open
  dictionary contracts (`Record<string, unknown>`, generic test fixtures, and
  untyped sandbox/JSON boundaries) where known values intentionally flow into
  broader contract types.
- `no-reflect-apply`: conflicts with untyped runtime probes (such as invoking
  runtime-verified `WebAssembly.Instance` exports or Bun JSC diagnostics) where
  `Reflect.apply` calls a verified function without unsafe casts or `any`.

These are installation-policy differences, not changes to upstream code or
per-file suppressions. In particular, `Record<string, unknown>` is a legitimate
untyped JSON boundary here; an assertion safety comment does not override the
repository's existing ban on unsafe assertions. The Effect entry point is retained
as part of the pristine snapshot but is not registered: no package declares a
direct Effect dependency.

## Installation audit

On 2026-10-30, the initial 13-rule installation loaded the plugin through the
real Oxlint CLI and reported 971 findings across 157 existing files:

| Rule | Findings |
| --- | --- |
| `require-readable-spacing` | 917 |
| `no-conditional-empty-object-spread` | 42 |
| `no-known-value-widening` | 7 |
| `no-array-filter-map` | 3 |
| `no-reflect-apply` | 2 |

Reviewing those findings identified the four rule conflicts documented above
(`require-readable-spacing`, `no-conditional-empty-object-spread`,
`no-known-value-widening`, and `no-reflect-apply`), which were removed from
`.oxlintrc.json` instead of rewriting valid boundary code or weakening
`@stylistic`/`exactOptionalPropertyTypes` conventions. The three
`no-array-filter-map` findings were resolved by ignoring the frozen
`scripts/fixtures/search-legacy/**` fixture (1 finding) and refactoring the two
chaining sites in `scripts/studies/search/search-evaluation.ts` to single-pass
`.flatMap(...)` calls while preserving exact ordering and semantics.

CLI smoke probes verified that valid code passes, `Reflect.get` is rejected by
the custom rule, and an `unknown` parameter with `typeof` validation is allowed.
No per-file rule suppressions were added.

## Updating

Use an explicit upstream revision and compare against this pinned snapshot,
preserving local configuration decisions and both licenses. Do not overwrite the
directory blindly. Keep plugin code out of formatting/lint cleanup, verify plugin
loading through the real Oxlint CLI, and run `bun run typecheck`, `bun run check`,
and `bun run example`. Report unresolved findings rather than weakening rules or
changing boundary contracts simply to make checks pass.
