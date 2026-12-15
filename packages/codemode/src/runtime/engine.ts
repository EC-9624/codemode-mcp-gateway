/**
 * Worker-local execution inside a fresh QuickJS context. The engine owns the VM,
 * guest handles, bridge scope, and guest deadline; it borrows the bridge installer.
 *
 * QuickJS queues promise continuations but does not run them automatically. After
 * starting the submitted function, the engine pumps bounded batches of guest jobs,
 * yields when more jobs remain, or waits for a tool reply when the VM is idle.
 * A fulfilled return is not completion until started calls and queued jobs drain.
 *
 * Checkpoints surround VM work and error conversion because guest getters can call
 * tools or exhaust a deadline. Guest failures return results; broken infrastructure
 * throws. The worker entry converts those exceptions to private failure categories.
 */
import { Buffer } from "node:buffer";
import type { QuickJSContext, QuickJSHandle } from "quickjs-emscripten-core";
import { createVm } from "./vm.ts";
import type { ToolBridge } from "./guest-bridge.ts";
import type { ExecutionLimits } from "./limits.ts";
import type { GuestResult } from "./protocol.ts";
import { prepareScript, prepareRunner, startScript } from "./script.ts";

const JOBS_PER_TURN = 100;

/** Worker-local engine. Bridge handles belong to the execution's scope. */
export async function executeEngine(
  code: string,
  limits: ExecutionLimits,
  installToolBridge: (vm: QuickJSContext, scope: DisposableStack) => ToolBridge,
  interrupt: Int32Array<SharedArrayBuffer>,
): Promise<GuestResult> {
  // `using` disposes in reverse declaration order on return or throw, so bridge handles
  // are released before their VM. Both remain alive across the awaited execution.
  using vm = await createVm(limits);
  using bridgeScope = new DisposableStack();
  const bridge = installToolBridge(vm, bridgeScope);

  const result = await executeScript(
    vm,
    code,
    limits.timeoutMs,
    limits.maxOutputBytes,
    bridge,
    interrupt,
  );

  // Error conversion can invoke tools after the job loop's last failure/limit check.
  const stopped = bridgeOutcome(bridge);
  if (stopped) return stopped;

  if (
    !result.ok &&
    result.error.kind === "script" &&
    Buffer.byteLength(result.error.message, "utf8") > limits.maxOutputBytes
  ) {
    return outputLimit(limits.maxOutputBytes);
  }

  return result;
}

async function executeScript(
  vm: QuickJSContext,
  code: string,
  timeoutMs: number | undefined,
  maxOutputBytes: number,
  bridge: ToolBridge,
  interrupt: Int32Array<SharedArrayBuffer>,
): Promise<GuestResult> {
  const runtime = vm.runtime;
  using deadline = createDeadline(timeoutMs);

  // QuickJS polls this shared flag via Atomics even while worker message handling is blocked.
  const interrupted = () => Atomics.load(interrupt, 0) !== 0;

  // Infrastructure failures throw; admission limits and deadlines precede guest bridge failures.
  const checkpoint = (): GuestResult | undefined => {
    const stopped = bridgeOutcome(bridge);
    if (stopped) return stopped;

    if (interrupted()) {
      return {
        ok: false,
        error: { kind: "timeout", message: "Execution interrupted by the parent." },
      };
    }

    if (deadline.passed()) {
      return {
        ok: false,
        error: { kind: "timeout", message: `Execution exceeded the ${timeoutMs} ms limit.` },
      };
    }

    if (bridge.failure?.kind === "script") {
      return { ok: false, error: { kind: "script", message: bridge.failure.message } };
    }

    return undefined;
  };

  runtime.setInterruptHandler(
    () => bridge.failure !== undefined || interrupted() || deadline.passed(),
  );

  const submission = prepareScript(code);
  const parsed = checkpoint();
  if (parsed) return parsed;

  if (!submission.ok) {
    return { ok: false, error: { kind: "script", message: submission.message } };
  }

  using prelude = prepareRunner(vm, bridge.dispatcher, bridge.toolNames);
  const prepared = checkpoint();
  if (prepared) return prepared;

  if (prelude.error) throw new Error("Sandbox prelude initialization failed.");

  bridge.attach(prelude.value);
  using runner = vm.getProp(prelude.value, "run");

  using json = vm.getProp(vm.global, "JSON");
  using stringify = vm.getProp(json, "stringify");

  const failScript = (error: QuickJSHandle): GuestResult => {
    const result = scriptFailure(vm, error, stringify);

    // Error conversion can run guest getters/toJSON and exhaust the deadline.
    return checkpoint() ?? result;
  };

  using evaluated = startScript(vm, submission.source, runner);
  // An interrupted start surfaces as an error; the checkpoint classifies it first.
  const started = checkpoint();
  if (started) return started;

  if (evaluated.error) return failScript(evaluated.error);

  while (true) {
    const turn = checkpoint();
    if (turn) return turn;

    // Resolving a guest promise queues work; QuickJS does not run it for us.
    // This loop-body scope releases the result each turn, including on continue or return.
    using jobs = runtime.executePendingJobs(JOBS_PER_TURN);
    const pumped = checkpoint();
    if (pumped) return pumped;

    if (jobs.error) return failScript(jobs.error);

    const state = vm.getPromiseState(evaluated.value);
    if (state.type === "rejected") {
      using error = state.error;

      return failScript(error);
    }

    if (state.type === "fulfilled") {
      using result = state.value;
      // A return does not abandon calls already started by the script or toJSON.
      if (!runtime.hasPendingJob() && bridge.pendingCallCount === 0) {
        const json = vm.getString(result);
        const bytes = Buffer.byteLength(json, "utf8");
        const extracted = checkpoint();
        if (extracted) return extracted;

        if (bytes > maxOutputBytes) return outputLimit(maxOutputBytes);

        const value: unknown = JSON.parse(json);

        return checkpoint() ?? { ok: true, value };
      }
    }

    if (runtime.hasPendingJob()) {
      // Yield to host timers/I/O instead of monopolizing the microtask queue.
      await Bun.sleep(0);
      continue;
    }

    if (bridge.pendingCallCount === 0) {
      return {
        ok: false,
        error: {
          kind: "script",
          message: "Script is waiting on a promise with no pending host calls.",
        },
      };
    }

    // An interrupt handler cannot expire a script while QuickJS is idle.
    await Promise.race([deadline.expired, bridge.failureSignal, bridge.changeSignal]);
  }
}

/** Private infrastructure failures throw; a recorded admission limit is the outcome. */
function bridgeOutcome(bridge: ToolBridge): GuestResult | undefined {
  const failure = bridge.failure;
  if (failure === undefined) return undefined;

  if (failure.kind === "error") throw failure.error;

  if (failure.kind === "limit") return { ok: false, error: failure.limit };

  return undefined;
}

function outputLimit(maximum: number): GuestResult {
  return {
    ok: false,
    error: {
      kind: "limit",
      resource: "output",
      maximum,
      message: `Output exceeds the ${maximum} byte limit.`,
    },
  };
}

function createDeadline(timeoutMs: number | undefined) {
  const expiresAt = timeoutMs === undefined ? undefined : performance.now() + timeoutMs;
  const expiration = Promise.withResolvers<void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const passed = () => expiresAt !== undefined && performance.now() >= expiresAt;

  if (timeoutMs !== undefined && expiresAt !== undefined) {
    const tick = () => {
      if (disposed) return;

      if (passed()) {
        expiration.resolve();

        return;
      }

      // Re-arm if the host timer wakes before the monotonic deadline; clamp to timeoutMs
      // so floating-point ceiling cannot push a maximum deadline past the 32-bit timer limit.
      const remaining = Math.min(timeoutMs, Math.max(1, Math.ceil(expiresAt - performance.now())));
      timer = setTimeout(tick, remaining);
    };

    tick();
  }

  return {
    expired: expiration.promise,
    passed,
    [Symbol.dispose]() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

function scriptFailure(
  context: QuickJSContext,
  handle: QuickJSHandle,
  stringify: QuickJSHandle,
): GuestResult {
  if (context.typeof(handle) === "string") {
    // dump/getString truncate raw NULs. Captured JSON encoding preserves the
    // entire primitive message even after the guest replaces JSON.stringify.
    using encoded = context.callFunction(stringify, context.undefined, handle);
    if (encoded.error) {
      return {
        ok: false,
        error: { kind: "script", message: scriptErrorMessage(context.dump(encoded.error)) },
      };
    }

    const message: unknown = JSON.parse(context.getString(encoded.value));

    return { ok: false, error: { kind: "script", message: scriptErrorMessage(message) } };
  }

  // dump consumes promise handles (including nested promise reasons). A thrown
  // promise is an opaque thrown value, not a result to unwrap. Keep the caller's
  // handle borrowed and release only owned promise-state handles here.
  const state = context.getPromiseState(handle);
  if (state.type === "fulfilled" && state.notAPromise) {
    return {
      ok: false,
      error: { kind: "script", message: scriptErrorMessage(context.dump(handle)) },
    };
  }

  if (state.type === "fulfilled") state.value.dispose();

  if (state.type === "rejected") state.error.dispose();

  return { ok: false, error: { kind: "script", message: scriptErrorMessage(undefined) } };
}

function scriptErrorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }

  return "Script threw a value without an error message.";
}
