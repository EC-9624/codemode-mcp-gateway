import { SandboxLimits } from "../limits.ts";

/** Longer delays overflow host timers, which then fire immediately; sizes and counts share the range. */
export const MAX_LIMIT = SandboxLimits.totalTimeoutMs.maximum;

const EXECUTION_LIMIT_KEYS = [
  "timeoutMs",
  "memoryLimitBytes",
  "maxStackSizeBytes",
  "maxSourceBytes",
  "maxOutputBytes",
  "maxToolCalls",
  "maxConcurrentToolCalls",
] as const satisfies readonly (keyof typeof SandboxLimits)[];

export type ExecutionLimits = {
  readonly [K in (typeof EXECUTION_LIMIT_KEYS)[number]]: K extends "timeoutMs"
    ? number | undefined
    : number;
};

export const DEFAULT_LIMITS: ExecutionLimits = {
  timeoutMs: SandboxLimits.timeoutMs.default,
  memoryLimitBytes: SandboxLimits.memoryLimitBytes.default,
  maxStackSizeBytes: SandboxLimits.maxStackSizeBytes.default,
  maxSourceBytes: SandboxLimits.maxSourceBytes.default,
  maxOutputBytes: SandboxLimits.maxOutputBytes.default,
  maxToolCalls: SandboxLimits.maxToolCalls.default,
  maxConcurrentToolCalls: SandboxLimits.maxConcurrentToolCalls.default,
};

export function isPositiveInt(value: unknown, maximum = MAX_LIMIT): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= maximum;
}

/** Returns the first field outside its range, in declaration order. */
export function findInvalidLimit(limits: Readonly<Record<string, unknown>>) {
  for (const name of EXECUTION_LIMIT_KEYS) {
    if (name === "timeoutMs" && limits[name] === undefined) continue;

    const maximum = SandboxLimits[name].maximum;
    if (!isPositiveInt(limits[name], maximum)) return { name, maximum };
  }

  return undefined;
}
