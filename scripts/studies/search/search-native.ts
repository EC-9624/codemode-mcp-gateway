import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { parseArgs } from "node:util";
import { z } from "zod";
import { nativeTasks } from "../../fixtures/search-native/tasks.ts";
import {
  digest,
  gradeNative,
  loadNativeCatalog,
  NativeDiscovery,
  nativeOutcomeSchema,
  nativeToolNames,
} from "../../support/native-discovery.ts";

const { values } = parseArgs({
  args: process.argv.slice(2),
  strict: true,
  allowPositionals: false,
  options: {
    verify: { type: "boolean" },
    "approve-model-calls": { type: "boolean" },
    model: { type: "string" },
    "reserve-model-steps": { type: "string" },
    "max-calls": { type: "string", default: "8" },
    metadata: { type: "string", default: "text" },
    corpus: { type: "string", default: "mixed" },
    repeats: { type: "string", default: "1" },
    tasks: { type: "string" },
  },
});

ok(!(values.verify && values["approve-model-calls"]), "Verification cannot authorize model calls.");

ok(
  values["approve-model-calls"] ||
    (values.model === undefined && values["reserve-model-steps"] === undefined),
  "Model options require --approve-model-calls.",
);

const maxCalls = z.number().int().min(1).max(12).parse(Number(values["max-calls"]));
const repeats = z.number().int().min(1).max(3).parse(Number(values.repeats));
const track = z.enum(["text", "enriched"]).parse(values.metadata);
const corpus = z.enum(["fresh", "mixed"]).parse(values.corpus);
const selected = values.tasks?.split(",");

ok(
  selected === undefined || new Set(selected).size === selected.length,
  "Task IDs must be unique.",
);

for (const id of selected ?? [])
  ok(
    nativeTasks.some((task) => task.id === id),
    `Unknown task ${id}`,
  );

const tasks = nativeTasks.filter((task) => selected === undefined || selected.includes(task.id));
const catalog = await loadNativeCatalog(corpus);

for (const task of tasks) {
  if (task.expected.kind !== "tool") continue;

  for (const alternative of task.expected.alternatives)
    ok(
      catalog.validate(alternative.name, alternative.args).valid,
      `Invalid task arguments: ${task.id}`,
    );
}

const algorithms = ["gateway-frozen", "opencode-style", "pi-style"] as const;

const trials = Array.from({ length: repeats }, (_, repeat) =>
  tasks.flatMap((task, index) =>
    algorithms.map((_, position) => {
      const algorithm = algorithms[(position + index + repeat) % algorithms.length];
      ok(algorithm);

      return { algorithm, repeat, task };
    }),
  ),
).flat();

const controls = {
  algorithms,
  track,
  corpus,
  targetTools: catalog.tools.length,
  namespaces: catalog.namespaces,
  maxCalls,
  modelStepCeiling: maxCalls + 2,
  repeats,
  protocol: "native MCP tools, not textual actions",
  targetExecutionAvailable: false,
  nativeHelpers: ["search", "inspect", "submit_selection"],
};

const hashes = {
  ...catalog.hashes,
  tasks: digest(
    await Bun.file(new URL("../../fixtures/search-native/tasks.ts", import.meta.url)).text(),
  ),
  engine: digest(
    await Bun.file(new URL("../../support/native-discovery.ts", import.meta.url)).text(),
  ),
  driver: digest(
    await Bun.file(new URL("../../support/native-opencode.ts", import.meta.url)).text(),
  ),
  server: digest(
    await Bun.file(new URL("../../fixtures/native-discovery-server.ts", import.meta.url)).text(),
  ),
  runner: digest(await Bun.file(new URL(import.meta.url)).text()),
};

const requiredReservation = trials.length * (maxCalls + 2);

if (values.verify) {
  const { verifyNativeStudy } = await import("./verify-search-native.ts");
  await verifyNativeStudy(catalog);
  emit({
    phase: "verified",
    hashes,
    modelCalls: 0,
    targetExecutions: 0,
    note: "Scripted native MCP/protocol checks, not model accuracy.",
  });
} else if (!values["approve-model-calls"]) {
  emit({
    phase: "plan",
    controls,
    hashes,
    modelCalls: 0,
    targetExecutions: 0,
    trials: trials.map(({ task, ...trial }) => ({ ...trial, task: task.id })),
    requiredReservedModelSteps: requiredReservation,
    approvalRequired:
      "A new explicit model-call approval, model reference, and --reserve-model-steps covering this full plan. No previous experiment budget is reused.",
  });
} else {
  ok(
    values.model && values["reserve-model-steps"],
    "Specify --model and a new --reserve-model-steps allowance before any provider request.",
  );

  const reservation = z
    .number()
    .int()
    .positive()
    .max(1000)
    .parse(Number(values["reserve-model-steps"]));

  ok(
    reservation >= requiredReservation,
    "Reservation does not cover the plan. Select fewer tasks/repeats or explicitly approve enough steps.",
  );
  const slash = values.model.indexOf("/");
  ok(slash > 0 && slash < values.model.length - 1);
  const [id, variant, extra] = values.model.slice(slash + 1).split("#");
  ok(id && extra === undefined && (variant === undefined || variant.length > 0));
  const providerID = values.model.slice(0, slash);
  const model = variant === undefined ? { providerID, id } : { providerID, id, variant };

  const { NativeOpenCodeTrial, discoveryDirectory, hasNativeTurnGrounding } =
    await import("../../support/native-opencode.ts");

  emit({
    phase: "environment",
    controls,
    hashes,
    model,
    reservedModelSteps: reservation,
    requiredReservedModelSteps: requiredReservation,
    billingCostUsd: null,
    note: "OAuth plan. Reservation covers configured session step ceilings, not retries, token quota, or a dollar cap. No target tools are registered.",
  });
  const results = [];

  for (const trial of trials) {
    const directory = await discoveryDirectory();

    await using owned = new NativeOpenCodeTrial(directory, model, {
      algorithm: trial.algorithm,
      track,
      corpus,
      maxCalls,
    });

    const service = await owned.prepare();

    const startupRows = (await Bun.file(owned.audit).text())
      .trim()
      .split("\n")
      .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));

    strictEqual(startupRows.length, 1, "Unexpected helper operations before the model prompt.");
    const startup = startupRows[0];
    ok(startup);
    strictEqual(startup.phase, "started");
    strictEqual(startup.algorithm, trial.algorithm);
    strictEqual(startup.track, track);
    strictEqual(startup.corpus, corpus);
    strictEqual(startup.maxCalls, maxCalls);
    deepStrictEqual(
      startup.hashes,
      catalog.hashes,
      "Helper and runner disagree about frozen inputs.",
    );
    emit({
      phase: "trial-start",
      algorithm: trial.algorithm,
      task: trial.task.id,
      repeat: trial.repeat,
      directory,
      opencode: service.version,
      reservedModelSteps: owned.modelSteps,
    });
    const started = performance.now();
    const evidence = await owned.run(trial.task.request);
    const auditText = await Bun.file(owned.audit).text();

    const audit = auditText
      .trim()
      .split("\n")
      .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));

    strictEqual(audit[0]?.phase, "started", "Native audit startup evidence is missing.");

    const events = z
      .array(
        z.object({
          name: z.enum(nativeToolNames),
          args: z.unknown(),
          observation: z.unknown(),
          outcome: nativeOutcomeSchema,
        }),
      )
      .parse(audit.slice(1));

    for (const [index, event] of events.entries()) {
      strictEqual(
        event.outcome.attempts,
        index + 1,
        "Audit sequence contains missing or restarted handler state.",
      );
      ok(event.outcome.admitted <= maxCalls, "Server admission limit exceeded.");
    }

    ok(
      events.length <= evidence.calls.filter((call) => call.helper).length,
      "Audit contains native operations absent from the model transcript.",
    );
    const last = events.at(-1);
    const empty = new NativeDiscovery(catalog, trial.algorithm, track, maxCalls).outcome();
    const outcome = nativeOutcomeSchema.parse(last?.outcome ?? empty);
    const initialGrade = gradeNative(trial.task, outcome, catalog);

    const turnGrounding = hasNativeTurnGrounding(
      outcome,
      evidence,
      catalog,
      trial.algorithm,
      track,
    );

    const grade = {
      ...initialGrade,
      success: initialGrade.success && turnGrounding,
      grounded: initialGrade.grounded && turnGrounding,
      failure:
        initialGrade.success && !turnGrounding ? "native-turn-grounding" : initialGrade.failure,
    };

    const result = {
      algorithm: trial.algorithm,
      task: trial.task.id,
      repeat: trial.repeat,
      expectedKind: trial.task.expected.kind,
      elapsedMs: performance.now() - started,
      outcome,
      grade,
      modelStepBudgetReached: evidence.modelSteps >= owned.modelSteps,
      ...evidence,
      auditSha256: digest(auditText),
    };

    results.push(result);
    emit({ phase: "trial-result", ...result, events });
  }

  for (const algorithm of algorithms) {
    const members = results.filter((result) => result.algorithm === algorithm);
    emit({
      phase: "summary",
      algorithm,
      trials: members.length,
      successes: members.filter((result) => result.grade.success).length,
      modelSteps: members.reduce((sum, result) => sum + result.modelSteps, 0),
      auditedAdmissions: members.reduce((sum, result) => sum + result.outcome.admitted, 0),
      nativeAttempts: members.reduce((sum, result) => sum + result.calls.length, 0),
      inputTokens: members.reduce((sum, result) => sum + result.usage.input, 0),
      outputTokens: members.reduce((sum, result) => sum + result.usage.output, 0),
      reasoningTokens: members.reduce((sum, result) => sum + result.usage.reasoning, 0),
      cacheReadTokens: members.reduce((sum, result) => sum + result.usage.cacheRead, 0),
      cacheWriteTokens: members.reduce((sum, result) => sum + result.usage.cacheWrite, 0),
      reportedCostUsd: members.reduce((sum, result) => sum + result.usage.reportedCostUsd, 0),
      billingCostUsd: null,
      failures: members.flatMap((result) =>
        result.grade.success
          ? []
          : [
              {
                task: result.task,
                failure: result.grade.failure,
                modelStepBudgetReached: result.modelStepBudgetReached,
              },
            ],
      ),
    });
  }

  emit({
    phase: "completed",
    trials: results.length,
    reservedModelSteps: requiredReservation,
    observedModelSteps: results.reduce((sum, result) => sum + result.modelSteps, 0),
    targetExecutions: 0,
    comparisonComplete: results.length === trials.length,
    billingCostUsd: null,
  });
}

function emit(record: Readonly<Record<string, unknown>>): void {
  console.log(JSON.stringify(record));
}
