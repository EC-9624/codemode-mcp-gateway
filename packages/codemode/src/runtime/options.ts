import { SandboxLimits } from "../limits.ts";
import type { SandboxOptions, ToolException } from "../types.ts";
import { isPositiveInt, type ExecutionLimits } from "./limits.ts";

/** Fixed, validated configuration. Cancellation belongs to each execution. */
export type ResolvedOptions = {
  readonly limits: ExecutionLimits;
  readonly totalTimeoutMs: number | undefined;
  readonly maxConcurrentExecutions: number;
  readonly onToolException: ((exception: ToolException) => void) | undefined;
};

/** Apply built-in defaults and validate once, before reading tool bindings. */
export function resolveOptions(options: SandboxOptions): ResolvedOptions {
  const limits: ExecutionLimits = {
    timeoutMs: resolveOptionalLimit(options, "timeoutMs"),
    memoryLimitBytes: resolveRequiredLimit(options, "memoryLimitBytes"),
    maxStackSizeBytes: resolveRequiredLimit(options, "maxStackSizeBytes"),
    maxSourceBytes: resolveRequiredLimit(options, "maxSourceBytes"),
    maxOutputBytes: resolveRequiredLimit(options, "maxOutputBytes"),
    maxToolCalls: resolveRequiredLimit(options, "maxToolCalls"),
    maxConcurrentToolCalls: resolveRequiredLimit(options, "maxConcurrentToolCalls"),
  };

  return {
    limits,
    totalTimeoutMs: resolveOptionalLimit(options, "totalTimeoutMs"),
    maxConcurrentExecutions: resolveRequiredLimit(options, "maxConcurrentExecutions"),
    onToolException: options.onToolException,
  };
}

type OptionalLimitKey = "timeoutMs" | "totalTimeoutMs";
type RequiredLimitKey = Exclude<keyof typeof SandboxLimits, OptionalLimitKey>;

/** Read once and preserve a JavaScript caller's null so validation rejects it. */
function resolveRequiredLimit(options: SandboxOptions, name: RequiredLimitKey): number {
  const raw = options[name];
  const value = raw === undefined ? SandboxLimits[name].default : raw;
  const maximum = SandboxLimits[name].maximum;
  if (!isPositiveInt(value, maximum)) {
    throw new RangeError(`${name} must be an integer from 1 to ${maximum}.`);
  }

  return value;
}

function resolveOptionalLimit(options: SandboxOptions, name: OptionalLimitKey): number | undefined {
  const value = options[name];
  if (value === undefined) return undefined;

  const maximum = SandboxLimits[name].maximum;
  if (!isPositiveInt(value, maximum)) {
    throw new RangeError(`${name} must be an integer from 1 to ${maximum}.`);
  }

  return value;
}
