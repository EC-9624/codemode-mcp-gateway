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
Oxlint and Oxfmt ignore the vendored directory to preserve the upstream snapshot.
The existing Stylistic plugin and native rules remain unchanged.

Thirteen generic rules are enabled at error severity in `.oxlintrc.json`, alongside
the existing native `oxc/no-accumulating-spread` rule. Five upstream generic rules
are intentionally not enabled because `AGENTS.md` explicitly permits untyped
boundaries and forbids banning legitimate `unknown` and runtime validation merely
to satisfy a preset:

- `no-runtime-typeof`
- `no-unknown-parameters`
- `no-unknown-returns`
- `no-unknown-type-aliases`
- `no-unsafe-dictionary-type`

These are installation-policy differences, not changes to upstream code or
per-file suppressions. In particular, `Record<string, unknown>` is a legitimate
untyped JSON boundary here; an assertion safety comment does not override the
repository's existing ban on unsafe assertions. The Effect entry point is retained
as part of the pristine snapshot but is not registered: no package declares a
direct Effect dependency.

Installation does not authorize automated application-code migration. Run
`bun run lint` to see outstanding findings; review semantic changes separately.

## Installation audit

On 2026-10-30, the real Oxlint CLI loaded the plugin and reported 971 findings
across 157 existing files:

| Rule | Findings |
| --- | --- |
| `require-readable-spacing` | 917 |
| `no-conditional-empty-object-spread` | 42 |
| `no-known-value-widening` | 7 |
| `no-array-filter-map` | 3 |
| `no-reflect-apply` | 2 |

No application-code fixes or suppressions were applied. These findings leave
`bun run lint` and therefore `bun run check` failing until an authorized cleanup
is completed. Spacing findings are separately autofixable; review the other
findings for ownership, callback ordering, and supported boundary behavior before
changing them. Do not rewrite correct boundary code merely to clear diagnostics.

CLI smoke probes verified that valid code passes, `Reflect.get` is rejected by
the custom rule, and an `unknown` parameter with `typeof` validation is allowed.
The repository typecheck passes; installation does not claim the newly enabled
lint policy has already been migrated across the source tree.

## Updating

Use an explicit upstream revision and compare against this pinned snapshot,
preserving local configuration decisions and both licenses. Do not overwrite the
directory blindly. Keep plugin code out of formatting/lint cleanup, verify plugin
loading through the real Oxlint CLI, and run `bun run typecheck`, `bun run check`,
and `bun run example`. Report unresolved findings rather than weakening rules or
changing boundary contracts simply to make checks pass.
