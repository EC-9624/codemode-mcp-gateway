# Native tool-discovery pilot

> **Archived preparation.** Entry points moved to
> [scripts/studies/search/](../scripts/studies/search/README.md); commands below use
> former root aliases. This pilot compares frozen historical candidates, not the
> current BM25. Preparation records are retained; no native-model batch was run.

The next experiment uses **real native MCP function calls**, not JSON actions in
assistant text. It adds fresh nondeveloper metadata while keeping the three
comparison rankers frozen. **No new model batch has been authorized or run.**

## Prepare and verify without model calls

```sh
bun run eval:search:native
bun run eval:search:native --verify
bun run eval:search:native --verify --corpus fresh
```

The default command only prints controls, input/source hashes, trial order, and the
required step reservation. Verification uses actual MCP clients over in-memory and
stdio transports, plus injected OpenCode API fixtures. Neither command creates an
OpenCode model session or invokes target tools.

The default plan has **six authored tasks × three rankers = 18 trials**, one
repetition, text-only search metadata, and 155 tools in the mixed catalog. Each trial
admits up to **eight discovery handlers** and configures an OpenCode ceiling of
**ten model steps**, allowing space for final receipt/response. The whole plan
requires a new **180-session-step reservation**, not the old pilot's leftover budget.

## Fresh data and limits

`scripts/fixtures/search-native/catalogs.json` preserves all **seven Maps** and
**eight Slack** literal tool definitions from
`modelcontextprotocol/servers-archived@9be4674d1ddf8c469e6461a27a337eeb65f76c2e`:

- `src/google-maps/index.ts`
- `src/slack/index.ts`

Names, descriptions, and input schemas are unchanged. The source paths, revision,
raw-source digests, and MIT notice are retained. The capture script strips
TypeScript for static AST parsing and accepts only literal metadata; it **never
imports or executes upstream handlers**. No Maps/Slack credentials are needed.

```sh
bun run scripts/search-native-snapshot.ts
bunx --no-install oxfmt --write scripts/fixtures/search-native/catalogs.json
```

The frozen snapshot digest is
`99f4cafd8eac5137cbc95750275151320220c0ae029b1e088fcb834a72de28b8`.
The loader also checks the prior catalog, gateway artifact, and ranker-port digests.
Capture is an explicit network operation; ordinary planning/verification is offline.

The new tasks cover coordinate-to-address lookup, a multi-origin distance matrix,
thread replies, a detailed person profile, taxi booking/payment absence, and a
missing scheduled-message capability. All IDs/content are synthetic. The requested
unsupported operations are judged **relative to this pinned catalog**—not claims
about what modern Slack or Maps APIs can do.

These catalogs are **new to this suite**, not guaranteed unknown to a model. Both
are older reference implementations from one repository, not independently sampled
production deployments. Tasks are authored, only four are supported, and most give
a clear service hint. The default corpus mixes in the earlier 140 Git/GitHub tools
without clones; `--corpus fresh` uses just the fifteen new tools. This is more diverse
than Git-only evaluation, not broad real-world accuracy or a new blind holdout.

## Native interface and containment

The local fixture registers exactly:

1. `search`: capability query, optional namespace and paging; eight name/description
   previews per page, first-line descriptions capped at 320 characters.
2. `inspect`: complete description/schema for an exact name already discovered;
   inspections over 32 KiB fail explicitly rather than truncate schema support.
3. `submit_selection`: one final tool name/arguments or unsupported answer. It
   returns only a terminal **recorded receipt**, never execution or grading feedback.

Maps/Slack/Git/GitHub names are **metadata, not registered executable tools**. The
helper has no target clients, callbacks, API keys, or target dispatch method. Unknown
target-tool calls are rejected at the MCP boundary, including in the real wire test.

Each trial gets a new temporary OpenCode Location, session, and helper process/state.
Only `discovery_native_search`, `discovery_native_inspect`, and
`discovery_native_submit_selection` receive native permission exceptions after a
catch-all deny. The MCP server has `codemode: false`, so these are direct native
functions; `execute`, shell, file reads/edits, browsers, and other MCP tools remain
denied. Other configured MCP entries are disabled in that temporary Location.

Preflight checks the exact Location, agent system/step ceiling, permission exceptions,
helper connection, model availability/native-tool capability, and an OAuth-only,
unpriced OpenAI connection. Only connection metadata is read, not credential secrets.
The helper startup audit must agree with the runner's algorithm, corpus, limits, and
frozen inputs before a model prompt is sent. No task labels are passed to the server
or model; grading happens only in the parent after the native session finishes.

This is **not an OS sandbox**. Provider settings, plugins, and global instructions
are service-owned/inherited, as in the prior pilot. Native permissions do not
sandbox arbitrary plugin code. Only this run's session is interrupted and its
Location's helper disconnected; no shared-service restart, global config edit,
history deletion, or live target operation is part of the runner. Generated configs,
audit files, and service transcripts remain available for inspection.

## Scoring and native ordering

A supported success requires an acceptable tool, schema-valid arguments without
coercion/default insertion, the task's strict argument/scope checks, and discovery
plus inspection. Unsupported answers are scored separately from evidence of search.
Receipt acceptance alone does not imply any of these conditions.

Native batches can run helpers in parallel. **Handler order is not enough to prove
that the model received a schema before selecting a tool.** The parent therefore
uses assistant-turn indices as well as the audit:

- For a selected tool, a valid earlier search turn must expose that name within its
  returned page; an inspection must occur in a later turn; final submission must be
  later still. The deterministic ranker/page is replayed for provenance, without
  using expected task answers.
- An unsupported submission must follow a valid search in an earlier model turn.
- Independent parallel searches are allowed. Parallel dependent inspect/submit
  calls do not count as grounded selection.

This establishes an opportunity to receive feedback, not proof of model attention
or true endpoint capabilities. Schema acceptance and strict authored strings are
bounded checks, not a general semantic-equivalence judge. Independent label review
and repeated trials remain necessary before making a ranking decision.

Results distinguish pre-retrieval abstention, relevant tools absent from observed
results, wrong selection, schema arguments, task arguments, missing grounding,
native-call admission exhaustion, model-step exhaustion, and no submission. These
are observed failure categories, **not automatic causal blame on a ranker**.

## Budgets and eventual live execution

No model is chosen by default. After a **new explicit approval**:

```sh
bun run eval:search:native --approve-model-calls \
  --model 'openai/gpt-6-luna#low' --reserve-model-steps 180
```

The reservation must cover the entire printed plan's configured step ceilings
before any model request. To approve a smaller experiment, choose task IDs with
`--tasks id,id`, fewer repetitions, or a smaller `--max-calls` limit and review its
new plan. `--repeats 1..3`, `--metadata text|enriched`, and `--corpus fresh|mixed` are
identical across all candidates within one run. Algorithm order rotates by task
and repetition; sessions are never reused.

**Reserved model steps are not dollars, tokens, or raw HTTP transmissions.** Service/
provider retries and inherited output limits may consume additional quota. This
runner supports the existing ChatGPT OAuth route only; priced API/key/environment
fallback is rejected. Service-reported dollars are recorded as such; actual billing
remains unknown, not asserted free. The previous experiment's 144-request allowance
is not carried forward.

Server admissions, SDK-rejected inputs, and native model attempts are distinct.
Invalid inputs rejected before a handler need not appear in the server audit, but
still appear in the model transcript and consume its step budget. After submission
or admission exhaustion the helper refuses further actions. Task failures are
retained; there is no automatic retry-until-success. Missing usage, a possible
non-helper execution, audit corruption/failure, or infrastructure exceptions abort
the batch rather than becoming success-shaped or zero-cost fallback results.

## Current evidence

Local checks establish actual native MCP round trips, the three-tool surface,
blocked target invocation, final/immutable receipts, argument and scope validation,
pagination, budget refusal, cross-turn grounding, deny-all/exact permission rules,
native-message usage parsing, CLI approval/reservation gates with an empty `PATH`,
and **natural stdio EOF exit** of the actual child process. Injected API checks
exercise the one-prompt native loop and owned interrupt/disconnect cleanup.

**22 scripted contract scenarios pass in each corpus mode**, and all **1,175
package tests** pass (655 codemode, 75 MCP, 445 gateway). These scope runs overlap;
they are not 44 independent tasks or model-accuracy samples. Typecheck, focused
lint/format, the existing search gates, example, packed consumers, and standalone
verification also pass. The preparation-only
[measurement record](measurements/search-native-preparation.json) retains controls,
frozen input/source hashes, zero-call status, and validation counts.

A separate **service-only preflight** against OpenCode **2.2.5** connected the helper,
checked native permissions and Luna's advertised tool capability, and observed only
the audit startup record: **zero model sessions, model calls, and target executions**.
This does not establish model behavior, quota consumption, or a native ranker winner.
Existing library/search checks remain unchanged; repository-wide pre-existing lint
and unfinished scheduling-format blockers are not hidden or repaired here.
