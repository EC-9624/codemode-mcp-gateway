import type { QuickJSContext } from "quickjs-emscripten-core";
import { DEFAULT_LIMITS } from "../../src/runtime/limits.ts";
import { executeEngine } from "../../src/runtime/engine.ts";
import { callTool, serializeToolResult, type SandboxTool } from "../../src/tools.ts";
import { installGuestToolBridge } from "../../src/runtime/guest-bridge.ts";
import type { ToolCallLimits } from "../../src/runtime/budget.ts";
import { interruptFlag } from "./workers.ts";

export function executeLocally(
  code: string,
  tools: Readonly<Record<string, SandboxTool>> = {},
  timeoutMs = 1000,
  limits: ToolCallLimits = DEFAULT_LIMITS,
) {
  return executeEngine(
    code,
    { ...DEFAULT_LIMITS, timeoutMs },
    (vm, scope) => installLocalToolBridge(vm, tools, scope, limits),
    interruptFlag(),
  );
}

/** Worker transport would hide the VM handles and original exceptions these tests inspect. */
export function installLocalToolBridge(
  vm: QuickJSContext,
  tools: Readonly<Record<string, SandboxTool>>,
  scope: DisposableStack,
  limits: ToolCallLimits = DEFAULT_LIMITS,
) {
  const registry = new Map(Object.entries(tools));
  const context = { signal: new AbortController().signal };

  const bridge = installGuestToolBridge(
    vm,
    [...registry.keys()],
    (call) => {
      const tool = registry.get(call.name);
      if (!tool) throw new Error("Test bridge referenced an unknown tool.");

      const args: unknown = call.argsJson === undefined ? undefined : JSON.parse(call.argsJson);
      void callTool(tool, args, context)
        .then((result) => {
          if (scope.disposed) return;

          bridge.receive({
            type: "tool-result",
            callId: call.callId,
            result: serializeToolResult(result),
          });
        })
        .catch((error: unknown) => bridge.fail(error));
    },
    scope,
    limits,
  );

  return bridge;
}
