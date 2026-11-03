# Controlled agent-discovery comparison

> **Archived experiment.** Entry points moved to
> [scripts/studies/search/](../scripts/studies/search/README.md); former root aliases
> below are historical. Recorded model usage/results are unchanged and concern
> frozen historical candidates, not current BM25. No new model batch is authorized.

This opt-in harness measures **search → inspect → refine → select** over the frozen
real-metadata pilot catalog. It does not modify production ranking and has **no
target-tool execution path**. Local verification and model-backed measurements are
reported separately.

## Run without a model

```sh
bun run eval:search:agents          # print the plan; zero model/API calls
bun run eval:search:agents --verify # scripted contracts; zero model/API calls
```

The default plan has six new authored tasks × three rankers × one repetition:
**18 independent trials**, each with at most eight action decisions (**144 admitted
host decision requests** in total). Algorithm order rotates across tasks/repetitions.
It prints exact controls, trial order, and source/fixture hashes, not a success score.

Verification exercises 51 scripted contract scenarios, including three-ranker
discovery/inspection, wrong or schema-invalid arguments, attempted execution,
malformed actions followed by repair, refined searches, pagination, unsupported
selection, early guessing, step/context/spend exhaustion, trial independence,
OpenCode message parsing, disabled MCP servers, deny-all permissions, usage accounting,
failure/no-retry behavior, and CLI approval gates with an empty `PATH`.

These checks establish harness behavior, **not that a model can discover the right
tools**. API responses are injected fixtures during verification; actual model runs
and adapter failures must be reported separately.

### ChatGPT subscription plans

The [OpenCode ChatGPT connection](https://opencode.ai/v2/docs/providers/#chatgpt)
reports no dollar pricing. Use explicit decision accounting rather than weakening
the USD guard or treating unknown pricing as free:

```sh
bun run eval:search:agents --approve-model-calls \
  --model 'openai/gpt-6-luna#low' --subscription-plan --max-model-decisions 144
```

The user-approved Luna model/variant was discovered in the enabled OpenAI catalog.
Preflight requires an unpriced OpenAI model and an authenticated OAuth-only
integration; API-key or environment-credential fallback is rejected. Only connection
metadata is read, not credential secrets. Subscription and USD budget flags are
mutually exclusive.

The global decision count is checked **before** admitting each host request. It
does not bound service-internal retries, token generation, or provider plan quota.
`reportedCostUsd` remains the service's raw report, while `billingCostUsd` is unknown
(`null`); `accountingMode` explicitly identifies subscription decision accounting.
Zero reported dollar cost is not a claim of free or unlimited subscription usage.

## Paid execution: explicit approval required

After agreeing on a model and post-request spending threshold:

```sh
bun run eval:search:agents --approve-model-calls \
  --model 'PROVIDER/MODEL[#VARIANT]' --stop-after-usd AMOUNT
```

There is no default model or usage limit. The command rejects missing approval,
missing model, zero/nonfinite spending amounts, unknown tasks, and invalid controls
before any provider request. Provider credentials stay with OpenCode; none are copied
into this repository. OpenCode V2 and Bun are required. The selected model must be
enabled. USD accounting requires nonzero price metadata; explicit subscription
decision accounting is the only supported unpriced path.

**`--stop-after-usd` is NOT a hard billing cap.** Requests are sequential, and the
harness checks OpenCode's reported cost before admitting another decision. The
last in-flight decision and OpenCode/provider internal retries can overshoot the
threshold. Model output limits/settings are inherited, not controlled by this flag.
Provider invoices, retries with unreported cost, and unrelated service activity are
not independently metered. Use a provider-side quota if a hard ceiling is required.
No paid run should be launched without accepting this distinction.

Available controls, identical for every candidate within one run:

- `--max-actions 1..12` (default **8**, includes search, inspection, malformed output,
  and final submission; it is not a native tool-call budget).
- `--repeats 1..3` (default **1**). Each trial gets a new session, never a continuation
  from another ranker/task. Repetitions can probe variance, not eliminate it.
- `--metadata text|enriched` (default **text**, identical names/descriptions for search).
  Enriched uses the unchanged metadata projections from the offline pilot. Inspection
  always returns the same full description and input schema for all rankers.
- `--tasks id,id` selects a unique subset. Omitting it uses all six. The printed plan
  shows their IDs; a single task still runs all three candidates.

## Model interaction and containment

The interaction is a **controlled textual JSON action protocol**, not OpenCode/Pi's
native tool calling and not an end-to-end integration of those products. Its purpose
is to isolate discovery strategy under the same model and feedback protocol.

Each model response must be exactly one action:

```json
{"type":"search","query":"capability keywords","namespace":"github","offset":0}
{"type":"inspect","name":"exact returned name"}
{"type":"submit_selection","selection":{"kind":"tool","name":"exact inspected name","args":{}}}
{"type":"submit_selection","selection":{"kind":"unsupported","reason":"missing advertised capability"}}
```

`namespace` and `offset` are optional. Search returns up to eight original tool names,
namespace labels, and first-line description previews capped at 320 characters.
Paging follows the same algorithm's full result ordering. Both Git/GitHub catalogs
are available; namespace filtering is the agent's choice, not an oracle task hint.

Inspection requires that search already returned the exact name. It returns the
complete description/input schema if the serialized tool fits 32 KiB; oversized
descriptions produce an explicit error, not a silently incomplete schema. A JSON
action is limited to 8192 bytes; serialized harness history is limited to 128 KiB.
The latter is not a cap on the model's entire system prompt or provider context.
Invalid actions receive bounded protocol feedback and consume a decision. Submission
is final; grading feedback never returns to the model.

The harness owns only metadata, ranking functions, schemas, and discovery state.
It contains no GitHub/Git target client, callback, dispatch method, credential, or
upstream server process. `execute`, `call`, and other invented action shapes are
rejected; even a valid selection is only inspected and scored locally.

For live decisions, a temporary OpenCode Location disables inherited MCP entries,
adds **no** MCP servers, disables snapshots/warming/automatic compaction, and defines
a two-step-ceiling primary agent with a final catch-all deny and no subsequent
allow/ask rules. Additional service-generated denies are accepted. Preflight
checks the effective agent and that every listed MCP server is disabled before any
model prompt. Returned native tool parts or model/provider/variant fallback abort
the batch. Only the public task, namespace labels, protocol, and observations are
sent by the harness—never expected selections, grading rules, or authored search
rewrites. Ranker identity is not included in its model prompts.

The service's final step forces a summary, so a one-step configuration does not
permit the intended JSON-action response. With a two-step ceiling, the first model
response normally ends the prompt without any native tool call. The harness still
admits at most one host decision request per action; any native tool part aborts.
The temporary config is written before initializing its Location, without an
explicit reload of an existing Location. Assistant transcript pages are followed
to an empty page or absent next cursor; a non-null timeline cursor alone does not
establish that another page contains messages.

This is not OS/process isolation. Provider configuration, plugins, and global
instructions remain inherited from the user's OpenCode service and can affect
context or behavior. The service may connect configured integrations while its
configuration is being inspected; preflight checks the disabled state before model
work. Native permissions do not sandbox arbitrary service/plugin code. Review the
inherited configuration before an authorized run; do not interpret the harness's
absent target dispatch as a guarantee about unrelated service activity.

## Tasks and scoring

`scripts/fixtures/search-discovery-tasks.ts` contains four supported tasks (editing
an existing gist, reading organization property definitions, starring a repository,
and listing organization discussion categories) and two unsupported tasks (native
gist ownership transfer and automatic gist expiration). User-supplied IDs, content,
and scope are explicit so argument correctness can be checked rather than guessed.

These are new **authored** tasks over the **already inspected** Git/GitHub catalogs,
not new providers, captured real-user dialogs, or independently reviewed holdout data.
Task-specific expected arguments are only a bounded semantic check, not a general
natural-language correctness judge. Independent labeling and fresh nondeveloper
catalogs are still needed before a production ranking decision.

A supported-task success requires all of:

1. A selected tool in the authored acceptable alternatives.
2. Arguments accepted by its frozen input JSON Schema, with no coercion, defaults,
   or removal of properties. Standard formats are validated; unknown extension
   keywords are not used as capability assertions.
3. The task's explicit argument values/scope constraints, including omitted properties
   where an optional property would change the requested scope.
4. A preceding search and inspection of that selected tool.

Correct tool, schema validity, task-argument agreement, and inspection compliance
are also reported separately. Schema validity is not proof of authorization,
actual endpoint behavior, or complete semantic correctness.

For unsupported tasks, a final explicit unsupported selection after at least one
search is scored against the authored label. It is **not** proof that the agent
exhaustively established absence of a capability. A spurious unsupported selection
on a supported task fails. Guessing unsupported without discovery also fails.

## Evidence, spending, and lifecycle

JSONL output records plan/environment hashes, model/version, trial/session identity,
raw action text, feedback, per-decision input/output/reasoning/cache token counts,
reported cost, task outcome, and per-algorithm totals and matched-task paired deltas.
Latency includes model round trips and host discovery. OpenCode-reported costs are
estimates, not audited bills. A host decision may involve service-internal retries;
`modelDecisions` is not a count of HTTP transmissions.

Task failures are retained as results, not rerun until success. Step exhaustion is
a failed bounded attempt. A spending stop can leave incomplete trials and unequal
candidate coverage: `comparisonComplete` is then false, and unmatched/partial spend-
stopped trials do not receive paired comparisons. Do not compare unpaired aggregate
success counts as though they had the same tasks. A dependency failure, pagination
ambiguity, or missing usage aborts the batch, marks spend uncertain, and admits no
further requests. No final `completed` event means the comparison did not finish.

Only sessions created by this run are interrupted. The shared OpenCode service is
not restarted, and no existing sessions, configuration, credentials, or histories
are deleted. The generated temporary Location is retained at the emitted directory
for evidence; its config contains disabled server names, not copied credentials.
OpenCode transcripts remain in its normal session store. Redirect JSONL stdout to
a location you retain. Review model output and inherited context before sharing it.
An interrupted/failed API call is not guaranteed to cancel or undo provider work.

## Initial Luna setup attempt (not scored)

The first authorized `openai/gpt-6-luna#low` request reached the subscription
connection, but the adapter stopped on a non-null timeline cursor. The stored
response was inspected without replaying the request: OpenCode's one-step ceiling
had forced a maximum-steps summary, rather than a discovery action. The service
reported **971 input tokens and 58 output tokens** for this one response. No target
tool was invoked and no task result was accepted.

The corrected adapter resolves timeline pages to their end and uses a two-step
service ceiling, leaving the first response free to follow the JSON protocol. It
writes temporary configuration before initializing that Location, without an
explicit Location reload. It accepts a catch-all deny followed by additional
service-generated denies, but still rejects any later allow/ask rule. These are
adapter/containment corrections, not changes to rankers, tasks, or scoring.

The incomplete attempt remains in `search-discovery-luna-v1.jsonl`, its error log,
and the saved response under the session's OpenCode temporary directory. The fresh
comparison uses **143 remaining host decisions**, keeping both attempts within the
announced 144-decision admission bound. The invalid setup response is not included
in strategy success rates or passed off as a successful zero-cost request.

### Second attempt: phased-text adapter confound (not a clean ranking result)

The second run completed 18 trials using **73 host decisions**, reporting 5/6
successes for each strategy. All four supported requests selected schema-valid tools
and arguments for each strategy. However, the adapter had concatenated provider
`commentary` text parts with `final_answer` text parts. Valid final actions therefore
appeared as multiple adjacent JSON objects and were rejected, creating **20 false
protocol errors** and additional corrective model turns.

The three scored failures were unsupported answers without a preceding accepted
search: ownership transfer for gateway, gist expiration for OpenCode/Pi. Because
the faulty extraction changed the feedback/context, those scores and resource
differences are **confounded adapter diagnostics**, not clean ranking accuracy or
evidence that a strategy causes premature abstention. They are retained rather than
silently relabeled, repaired retrospectively, or discarded.

The extraction correction uses the provider's explicit `native.phase` marker:
only `final_answer` text is parsed when phases are present; unphased providers keep
the previous full-text behavior. Missing final-answer text fails explicitly. It does
not select whichever JSON happens to validate, infer an action from commentary,
change ranking/scoring, or discard token usage from the complete response. Two new
local contracts cover phase selection and the missing-final case.

A metadata-only audit of the stored responses confirmed that **all 20 rejected
responses had one valid final-answer JSON object**, across 116 text parts in total.
The original model requests were not replayed for this audit. A redacted diagnostic
ledger is retained in
[`measurements/search-discovery-luna-diagnostics.json`](measurements/search-discovery-luna-diagnostics.json),
including the original summaries, task outcomes, source hashes, and phase-audit
results. It intentionally excludes session IDs and commentary text.

The final fresh comparison was bounded to **70 remaining host decisions**, keeping
all three attempts within the original 144-decision admission allowance. The tasks,
rankers, metadata track, and grading remain unchanged; these inspected tasks are not
a new holdout, and no automatic retry-until-success policy is introduced.

## Corrected Luna pilot: completed

With `openai/gpt-6-luna#low` through the OAuth-only ChatGPT connection, OpenCode
**2.2.5**, original text metadata, one repetition, and eight decisions per trial:

| Strategy       | Supported selection + arguments | Grounded unsupported answers | Overall | Decisions | Search / inspect |
| -------------- | ------------------------------: | ---------------------------: | ------: | --------: | ---------------: |
| Frozen gateway |                             3/4 |                          2/2 | **5/6** |        18 |            8 / 4 |
| OpenCode-style |                         **4/4** |                          1/2 | **5/6** |        27 |           16 / 6 |
| Pi-style       |                         **4/4** |                          0/2 |     4/6 |        14 |            4 / 4 |

All **18 trials were attempted** under their full controls; 17 submitted and one
exhausted its eight-decision budget. There were **zero protocol/JSON errors** after
the phase fix, **zero target-tool executions**, and no batch usage-stop truncation.
The corrected run used **59 host decisions**, for **133 total** across all attempts
(1 setup + 73 confounded + 59 corrected), below the announced 144 allowance. No
additional model requests were made to improve the scores.

The raw scores do **not** establish a ranking winner:

- Gateway's supported failure (`bookmark-repository`) was a first-response
  unsupported answer **before any search**, not failure to retrieve the tool.
- Pi's two unsupported cases also submitted before any search. The final unsupported
  labels match the authored tasks, but lack the required discovery evidence, so
  both remain failures under the unchanged scoring rule.
- OpenCode's ownership-transfer case performed seven searches and one inspection,
  then exhausted the budget without submitting. This is a bounded discovery failure,
  not an invented tool execution or a silently dropped trial.
- All **eleven supported trials that actually searched** found the correct tool,
  inspected it, and supplied schema-valid, task-correct arguments. On these requests,
  agent-generated capability queries made all three retrieval strategies usable.

Three failures occurred before a ranker was invoked. Since ranker identity is not
in the model prompt, those failures cannot be attributed to its search results.
Lower token/call totals from prematurely abstaining are not an efficiency win.
There is one small, authored, stochastic sample—not evidence that gateway outranks
Pi generally, or a reversal of the offline real-metadata findings.

The corrected run reports **64,424 input**, **5,615 output**, **3,371 reasoning**, and
**21,504 cache-read** tokens using the service's separate raw counters (do not infer
a billing total by summing potentially overlapping counters). Reported dollars are
zero on this subscription route; actual billing and quota units remain unknown.
Latency was approximately 122/174/127 seconds per strategy in total, but includes
model/network variance and different amounts of exploration, so it is not a ranker
performance benchmark.

The redacted [measurement record](measurements/search-discovery-luna.json) retains
controls, hashes, all trial outcomes, final actions and condensed observations,
token/call counts, and matched-task deltas. Raw local/OpenCode transcripts remain
available; the published record excludes session IDs, temporary paths, provider
item IDs, and commentary text. Source hashes were verified against the completed run.

**Next decision:** keep the ranking policy unchanged. Before choosing a production
replacement, use native tool calling for search/inspect/submit, independent task
labels, fresh nondeveloper catalogs, and repeated matched trials. This text-protocol
pilot exposed model/interface and premature-abstention behavior as major confounders;
do not add domain-specific scoring rules to compensate for failures before search.

The [native pilot](search-native.md) now implements that interface and adds pinned
Maps/Slack metadata. Its local/service-only checks are complete; no new native model
batch has been run under the previous budget.

## Current verification status

The **51 local scripted contracts** and **1,175 package tests** pass (655 codemode,
75 MCP, 445 gateway), along with typecheck, focused lint/format, existing search
gates, the example, packed consumers, and standalone verification. Local verification
makes no provider requests, and target-tool execution is unavailable. The original
comparison ports, catalog, judgments, production ranking, and unfinished scheduling
patch remain unchanged. Model-run evidence is separate from these contract checks.

Root `bun run check` still stops at pre-existing repository-wide lint failures after
build/typecheck. Whole-repository formatting flags the three pre-existing unfinished
scheduling files (`search-scheduling.ts`, `search.ts`, and `catalog.test.ts`); new
files pass focused checks. These blockers were not bypassed, suppressed, or repaired
by changing unrelated work. No new model-accuracy claim follows from passing checks.
