/**
 * Worker side of the private guest protocol. One native dispatcher receives a
 * JSON call header and optional JSON arguments; ordinary guest promises and their
 * resolvers stay in the prelude. The supplied scope owns the dispatcher and the
 * settlement handle, not this object.
 *
 * Calls are validated and admitted before dispatch; excess concurrency waits in FIFO order.
 * A reply settles its guest promise, releases an active slot, dispatches the next queued
 * call, and wakes the engine. Decoding runs later on the guest job queue, so a then
 * getter can safely start another call after the previous call releases its slot.
 *
 * The first admission limit, guest settlement error, or infrastructure failure stops the
 * bridge. Exceptions must be recorded here: letting them escape a native callback would
 * make the SDK expose them as catchable guest errors instead of terminal failures.
 */
import type { QuickJSContext, QuickJSHandle } from "quickjs-emscripten-core";
import type { ToolCallLimit } from "../types.ts";
import { createToolCallBudget, type ToolCallLimits } from "./budget.ts";
import { GuestCall, GuestReply, ToolReply } from "./protocol.ts";

/** Private infrastructure failures throw; admission limits and guest OOMs are execution results. */
export type BridgeFailure =
  | { kind: "error"; error: unknown }
  | { kind: "limit"; limit: ToolCallLimit }
  | { kind: "script"; message: string };

export type ToolBridge = {
  /** Borrowed from the execution's scope; callers must not dispose it separately. */
  readonly dispatcher: QuickJSHandle;
  readonly toolNames: readonly string[];
  readonly pendingCallCount: number;
  /** Renewed after each settled reply; read the current promise before waiting. */
  readonly changeSignal: Promise<void>;
  /** The first failure wins; it stays undefined while the bridge is healthy. */
  readonly failure: BridgeFailure | undefined;
  readonly failureSignal: Promise<void>;
  /** Borrows the prelude API and adds an owned settlement handle to the supplied scope. */
  attach(api: QuickJSHandle): void;
  receive(reply: unknown): void;
  fail(error: unknown): void;
};

/**
 * Owns one native dispatcher and a private settlement handle in the supplied scope.
 * Guest promises live in the prelude. Dispatch must not synchronously re-enter the VM.
 */
export function installGuestToolBridge(
  context: QuickJSContext,
  toolNames: readonly string[],
  dispatch: (call: GuestCall) => void,
  scope: DisposableStack,
  limits: ToolCallLimits,
): ToolBridge {
  const names = new Set(toolNames);
  const budget = createToolCallBudget(limits);
  const activeCalls = new Set<number>();
  const queuedCalls: GuestCall[] = [];
  const failureSignal = Promise.withResolvers<void>();
  let change = Promise.withResolvers<void>();
  let failure: BridgeFailure | undefined;
  let settle: QuickJSHandle | undefined;
  let lastCallId = 0;

  const notify = () => {
    change.resolve();
    change = Promise.withResolvers<void>();
  };

  const stop = (next: BridgeFailure) => {
    if (failure !== undefined) return;

    failure = next;
    queuedCalls.length = 0;
    failureSignal.resolve();
  };

  const fail = (error: unknown) => stop({ kind: "error", error });

  const dispatchNext = () => {
    if (scope.disposed || failure !== undefined) return;

    const call = queuedCalls[0];
    // A full active budget leaves the call queued, not failed. Admission already
    // charged it against the total budget, so queueing cannot bypass the call limit.
    if (call === undefined || activeCalls.size >= limits.maxConcurrentToolCalls) return;

    queuedCalls.shift();
    activeCalls.add(call.callId);
    dispatch(call);
  };

  const dispatcher = scope.use(
    context.newFunction(
      "dispatch",
      (headerHandle = context.undefined, argsHandle = context.undefined) => {
        if (failure !== undefined) return context.false;

        try {
          const header =
            context.typeof(headerHandle) === "string" ? context.getString(headerHandle) : undefined;

          const argsType = context.typeof(argsHandle);
          let args: unknown;
          if (argsType === "string") args = context.getString(argsHandle);
          else if (argsType !== "undefined") args = null;

          const decoded = GuestCall.decode(header, args);
          if (!decoded.ok) {
            fail(new Error(decoded.message));

            return context.false;
          }

          const call = decoded.value;
          if (!names.has(call.name) || call.callId !== lastCallId + 1) {
            fail(new Error("Sandbox guest requested an unknown tool or invalid call ID."));

            return context.false;
          }

          const limit = budget.admit();
          if (limit !== undefined) {
            stop({ kind: "limit", limit });

            return context.false;
          }

          lastCallId = call.callId;
          queuedCalls.push(call);
          dispatchNext();

          return context.true;
        } catch (error) {
          // The SDK turns escaping native callback exceptions into guest-visible errors.
          fail(error);
        }

        return context.false;
      },
    ),
  );

  return {
    dispatcher,
    toolNames,
    get pendingCallCount() {
      return activeCalls.size + queuedCalls.length;
    },
    get changeSignal() {
      return change.promise;
    },
    get failure() {
      return failure;
    },
    failureSignal: failureSignal.promise,
    attach(api) {
      if (settle !== undefined) throw new Error("Sandbox guest bridge is already initialized.");

      settle = scope.use(context.getProp(api, "settle"));
    },
    receive(reply) {
      if (scope.disposed || failure !== undefined) return;

      try {
        const decoded = ToolReply.decode(reply);
        if (!decoded.ok) {
          fail(new Error(decoded.message));

          return;
        }

        if (!activeCalls.has(decoded.value.callId)) {
          fail(new Error("Sandbox worker received an unknown or duplicate tool reply."));

          return;
        }

        if (settle === undefined) throw new Error("Sandbox guest bridge is not initialized.");

        const encoded = GuestReply.encode(decoded.value);
        using header = context.newString(encoded.headerJson);
        // QuickJS returns a JS_EXCEPTION handle (typeof "unknown") when guest allocation OOMs.
        if (context.typeof(header) !== "string") {
          stop({ kind: "script", message: "out of memory" });

          return;
        }

        using payload =
          encoded.payloadJson === undefined ? undefined : context.newString(encoded.payloadJson);

        if (payload !== undefined && context.typeof(payload) !== "string") {
          stop({ kind: "script", message: "out of memory" });

          return;
        }

        using result = context.callFunction(
          settle,
          context.undefined,
          header,
          payload ?? context.undefined,
        );

        if (result.error) {
          const message = guestSettlementError(context, result.error);
          if (message !== undefined) {
            stop({ kind: "script", message });

            return;
          }

          throw new Error("Sandbox guest settlement failed.");
        }

        activeCalls.delete(decoded.value.callId);
        dispatchNext();
        notify();
      } catch (error) {
        // A broken settlement is terminal, never retried as a guest tool rejection.
        fail(error);
      }
    },
    fail,
  };
}

/**
 * Classify expected QuickJS guest failures (OOM, interruption, stack overflow) during
 * settlement; ordinary JS errors from a broken prelude stay terminal infrastructure faults.
 */
function guestSettlementError(context: QuickJSContext, error: QuickJSHandle): string | undefined {
  // Keep the caller's handle borrowed: dump consumes promise handles.
  const state = context.getPromiseState(error);
  if (state.type !== "fulfilled" || !state.notAPromise) {
    if (state.type === "fulfilled") state.value.dispose();

    if (state.type === "rejected") state.error.dispose();

    return undefined;
  }

  const value: unknown = context.dump(error);
  // QuickJS drops the InternalError allocation to null when the guest heap is completely full.
  if (value === null) return "out of memory";

  if (typeof value === "string") {
    // QTS_Dump falls back to ToCString when heap exhaustion prevents JSON serialization.
    return value.startsWith("InternalError: ") ? value.slice("InternalError: ".length) : undefined;
  }

  if (
    typeof value === "object" &&
    "name" in value &&
    value.name === "InternalError" &&
    "message" in value &&
    typeof value.message === "string"
  ) {
    return value.message;
  }

  return undefined;
}
