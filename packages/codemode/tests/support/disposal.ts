import { expect } from "bun:test";
import type { QuickJSContext } from "quickjs-emscripten-core";

export type ExecutionResources = { vm: QuickJSContext; scope: DisposableStack };

/** Asserts that exactly one execution ran and released its VM, runtime, and bridge scope. */
export function expectDisposedExecution(resources: readonly ExecutionResources[]) {
  expect(resources).toHaveLength(1);
  for (const { vm, scope } of resources) {
    expect(vm.alive).toBe(false);
    expect(vm.runtime.alive).toBe(false);
    expect(scope.disposed).toBe(true);
  }
}
