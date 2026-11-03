import { ok } from "node:assert";
import { parseArgs } from "node:util";
import { z } from "zod";
import { discoveryTasks } from "../../fixtures/search-discovery-tasks.ts";
import {
  discoveryAlgorithms,
  DiscoveryTrial,
  gradeDiscovery,
  loadDiscoveryCatalog,
  sha256,
} from "../../support/search-discovery.ts";

const { values } = parseArgs({
  args: process.argv.slice(2),
  strict: true,
  allowPositionals: false,
  options: {
    verify: { type: "boolean" },
    "approve-model-calls": { type: "boolean" },
    model: { type: "string" },
    "stop-after-usd": { type: "string" },
    "subscription-plan": { type: "boolean" },
    "max-model-decisions": { type: "string" },
    "max-actions": { type: "string", default: "8" },
    repeats: { type: "string", default: "1" },
    metadata: { type: "string", default: "text" },
    tasks: { type: "string" },
  },
});

const maxActions = z.number().int().min(1).max(12).parse(Number(values["max-actions"]));
const repeats = z.number().int().min(1).max(3).parse(Number(values.repeats));
const track = z.enum(["text", "enriched"]).parse(values.metadata);

ok(
  !(values.verify && values["approve-model-calls"]),
  "Verification cannot approve provider calls.",
);

ok(
  values["approve-model-calls"] ||
    (values.model === undefined &&
      values["stop-after-usd"] === undefined &&
      !values["subscription-plan"] &&
      values["max-model-decisions"] === undefined),
  "Provider options require --approve-model-calls; no provider calls were made.",
);

const selectedIds = values.tasks?.split(",");

ok(
  selectedIds === undefined || new Set(selectedIds).size === selectedIds.length,
  "Task IDs must be unique.",
);

if (selectedIds !== undefined) {
  for (const id of selectedIds)
    ok(
      discoveryTasks.some((task) => task.id === id),
      `Unknown task ${id}`,
    );
}

const tasks = discoveryTasks.filter(
  (task) => selectedIds === undefined || selectedIds.includes(task.id),
);

const catalog = await loadDiscoveryCatalog();

for (const task of tasks) {
  if (task.expected.kind === "unsupported") continue;

  for (const alternative of task.expected.alternatives)
    ok(
      catalog.validate(alternative.name, alternative.args).valid,
      `Invalid golden arguments: ${task.id}`,
    );
}

const controls = {
  algorithms: discoveryAlgorithms,
  track,
  scope: "mixed-with-optional-namespace-filter",
  tasks: tasks.map((task) => task.id),
  repeats,
  maxActions,
  searchPageSize: 8,
  searchDescriptionChars: 320,
  inspectionMaxBytes: 32768,
  historyMaxBytes: 131072,
  protocol: "text JSON actions; no native tools",
  nativeToolPermissions: "deny-all",
  nativeAgentSteps: 2,
  targetExecutionAvailable: false,
};

const hashes = {
  ...catalog.hashes,
  tasks: sha256(
    await Bun.file(new URL("../../fixtures/search-discovery-tasks.ts", import.meta.url)).text(),
  ),
  harness: sha256(
    await Bun.file(new URL("../../support/search-discovery.ts", import.meta.url)).text(),
  ),
  driver: sha256(
    await Bun.file(new URL("../../support/search-discovery-opencode.ts", import.meta.url)).text(),
  ),
  runner: sha256(await Bun.file(new URL(import.meta.url)).text()),
};

const trials = Array.from({ length: repeats }, (_, repeat) =>
  tasks.flatMap((task, taskIndex) =>
    discoveryAlgorithms.map((_, position) => {
      const algorithm =
        discoveryAlgorithms[(position + taskIndex + repeat) % discoveryAlgorithms.length];

      ok(algorithm);

      return { task, repeat, algorithm };
    }),
  ),
).flat();

if (values.verify) {
  const { verifySearchDiscovery } = await import("./verify-search-discovery.ts");
  await verifySearchDiscovery(catalog);
  emit({
    phase: "verified",
    modelCalls: 0,
    targetToolExecutions: 0,
    hashes,
    note: "Scripted protocol and adapter contracts, not model-driven discovery accuracy.",
  });
} else if (!values["approve-model-calls"]) {
  emit({
    phase: "plan",
    modelCalls: 0,
    targetToolExecutions: 0,
    controls,
    hashes,
    trials: trials.map(({ task, ...trial }) => ({ ...trial, task: task.id })),
    maxDecisionRequests: trials.length * maxActions,
    approvalRequired:
      "Explicit model and --approve-model-calls, with either --stop-after-usd or --subscription-plan --max-model-decisions. Dollar stops are post-request estimates; subscription decisions are not a plan-token or billing cap.",
  });
} else {
  ok(
    values.model,
    "Specify --model provider/model[#variant] and a usage limit before any provider calls.",
  );
  const separator = values.model.indexOf("/");
  ok(separator > 0 && separator < values.model.length - 1, "Use provider/model[#variant].");
  const providerID = values.model.slice(0, separator);
  const rest = values.model.slice(separator + 1);
  const [id, variant, extra] = rest.split("#");
  ok(id && extra === undefined && (variant === undefined || variant.length > 0));
  const model = variant === undefined ? { providerID, id } : { providerID, id, variant };
  ok(
    values["subscription-plan"]
      ? values["stop-after-usd"] === undefined && values["max-model-decisions"] !== undefined
      : values["stop-after-usd"] !== undefined && values["max-model-decisions"] === undefined,
    "Use exactly one budget: --stop-after-usd, or --subscription-plan --max-model-decisions.",
  );

  const limit = values["subscription-plan"]
    ? ({
        kind: "subscription-decisions",
        count: z.number().int().positive().max(1000).parse(Number(values["max-model-decisions"])),
      } as const)
    : ({
        kind: "reported-usd",
        amount: z.number().finite().positive().parse(Number(values["stop-after-usd"])),
      } as const);

  const { discoveryDirectory, DiscoverySpend, OpenCodeDiscovery } =
    await import("../../support/search-discovery-opencode.ts");

  const directory = await discoveryDirectory();
  const spend = new DiscoverySpend(limit);
  await using adapter = new OpenCodeDiscovery(directory, model, spend);
  emit({
    phase: "environment",
    controls,
    hashes,
    model,
    usageLimit: limit,
    directory,
    maxDecisionRequests: trials.length * maxActions,
    note: "Explicit model-call approval. Subscription mode counts host decision admissions, not provider retries or plan tokens; unpriced usage is not assumed free. USD stops are post-request estimates, not billing caps. Inherited provider configuration, plugins, and instructions remain service-owned.",
  });
  const service = await adapter.prepare();
  emit({
    phase: "preflight",
    opencode: service.version,
    nativeTools: "denied",
    connectedMcpServers: 0,
  });

  const results: {
    task: string;
    algorithm: string;
    repeat: number;
    grade: ReturnType<typeof gradeDiscovery>;
    expectedKind: "tool" | "unsupported";
    spendStopped: boolean;
    submitted: boolean;
    steps: number;
    searches: number;
    inspections: number;
    elapsedMs: number;
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reportedCostUsd: number;
  }[] = [];

  let modelDecisions = 0;

  for (const trial of trials) {
    if (!spend.canRequest) break;

    await adapter.start();
    emit({
      phase: "trial-start",
      task: trial.task.id,
      algorithm: trial.algorithm,
      repeat: trial.repeat,
      session: adapter.sessions.at(-1),
    });

    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reportedCostUsd: 0,
    };

    const outcome = await new DiscoveryTrial(catalog, trial.algorithm, track).run(
      trial.task.request,
      async (input) => {
        if (!spend.canRequest) return { stop: "spend" } as const;

        modelDecisions++;

        return adapter.decide(input);
      },
      maxActions,
      (event) => {
        ok(event.usage, "Paid decisions require usage accounting.");
        usage.inputTokens += event.usage.input;
        usage.outputTokens += event.usage.output;
        usage.reasoningTokens += event.usage.reasoning;
        usage.cacheReadTokens += event.usage.cache.read;
        usage.cacheWriteTokens += event.usage.cache.write;
        usage.reportedCostUsd += event.usage.reportedCostUsd;
        emit({
          phase: "action",
          task: trial.task.id,
          algorithm: trial.algorithm,
          repeat: trial.repeat,
          ...event,
        });
      },
    );

    const grade = gradeDiscovery(trial.task, outcome, catalog);
    emit({
      phase: "trial-result",
      task: trial.task.id,
      algorithm: trial.algorithm,
      repeat: trial.repeat,
      ...outcome,
      grade,
    });
    results.push({
      task: trial.task.id,
      algorithm: trial.algorithm,
      repeat: trial.repeat,
      grade,
      expectedKind: trial.task.expected.kind,
      spendStopped: outcome.status === "exhausted" && outcome.reason === "spend",
      submitted: outcome.status === "submitted",
      steps: outcome.steps,
      searches: outcome.searches,
      inspections: outcome.inspections,
      elapsedMs: outcome.elapsedMs,
      ...usage,
    });
    await adapter.finish();
  }

  for (const algorithm of discoveryAlgorithms) {
    const members = results.filter((result) => result.algorithm === algorithm);
    emit({
      phase: "summary",
      algorithm,
      trials: members.length,
      successes: members.filter((result) => result.grade.success).length,
      correctSelections: members.filter((result) => result.grade.correctSelection).length,
      schemaValidSelections: members.filter((result) => result.grade.schemaValid === true).length,
      unsupportedTrials: members.filter((result) => result.expectedKind === "unsupported").length,
      correctUnsupported: members.filter(
        (result) => result.expectedKind === "unsupported" && result.grade.success,
      ).length,
      spendStopped: members.filter((result) => result.spendStopped).length,
      decisions: members.reduce((sum, result) => sum + result.steps, 0),
      searches: members.reduce((sum, result) => sum + result.searches, 0),
      inspections: members.reduce((sum, result) => sum + result.inspections, 0),
      elapsedMs: members.reduce((sum, result) => sum + result.elapsedMs, 0),
      inputTokens: members.reduce((sum, result) => sum + result.inputTokens, 0),
      outputTokens: members.reduce((sum, result) => sum + result.outputTokens, 0),
      reasoningTokens: members.reduce((sum, result) => sum + result.reasoningTokens, 0),
      cacheReadTokens: members.reduce((sum, result) => sum + result.cacheReadTokens, 0),
      cacheWriteTokens: members.reduce((sum, result) => sum + result.cacheWriteTokens, 0),
      reportedCostUsd: members.reduce((sum, result) => sum + result.reportedCostUsd, 0),
    });
  }

  for (const result of results) {
    if (result.algorithm === "gateway-frozen" || result.spendStopped) continue;

    const baseline = results.find(
      (entry) =>
        entry.algorithm === "gateway-frozen" &&
        entry.task === result.task &&
        entry.repeat === result.repeat &&
        !entry.spendStopped,
    );

    if (baseline === undefined) continue;

    emit({
      phase: "paired",
      task: result.task,
      repeat: result.repeat,
      algorithm: result.algorithm,
      baseline: "gateway-frozen",
      delta: {
        success: Number(result.grade.success) - Number(baseline.grade.success),
        decisions: result.steps - baseline.steps,
        searches: result.searches - baseline.searches,
        inspections: result.inspections - baseline.inspections,
        inputTokens: result.inputTokens - baseline.inputTokens,
        outputTokens: result.outputTokens - baseline.outputTokens,
        reportedCostUsd: result.reportedCostUsd - baseline.reportedCostUsd,
        elapsedMs: result.elapsedMs - baseline.elapsedMs,
      },
    });
  }

  emit({
    phase: "completed",
    attemptedTrials: results.length,
    submittedTrials: results.filter((result) => result.submitted).length,
    plannedTrials: trials.length,
    comparisonComplete:
      results.length === trials.length && results.every((result) => !result.spendStopped),
    modelDecisions,
    admittedDecisions: spend.admittedDecisions,
    reportedCostUsd: spend.reportedUsd,
    billingCostUsd: null,
    accountingMode: limit.kind,
    targetToolExecutions: 0,
    directory,
    note: "Task failures are results, not reasons to retune/retry. Missing trials after the spend stop are not successes or comparable algorithm aggregates.",
  });
}

function emit(record: Readonly<Record<string, unknown>>): void {
  console.log(JSON.stringify(record));
}
