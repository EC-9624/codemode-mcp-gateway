import { ProtocolError } from "@modelcontextprotocol/client";
import {
  SandboxExecutionError,
  type ExecutionReport,
  type ToolException,
} from "@codemode-mcp-gateway/codemode";
import {
  executionOutcome,
  type ExecutionContext,
  type ExecutionOutcome,
  type SessionContext,
} from "./events.ts";
import type { Logger } from "./logger.ts";

/** Execution-local identifiers are passed explicitly through worker callbacks, not ambient globals. */
export class ExecutionObservation {
  private readonly started = performance.now();
  private readonly attributes: ExecutionContext;

  constructor(
    private readonly logger: Logger,
    session: SessionContext,
  ) {
    this.attributes = { ...session, "gw.execution.id": crypto.randomUUID() };
  }

  toolException(exception: ToolException): void {
    this.logger.emit({
      name: "gw.tool.exception",
      attributes: {
        ...this.attributes,
        "gw.tool.name": exception.name,
        "gw.tool.call_id": exception.callId,
        "error.type": exception.cause instanceof ProtocolError ? "mcp_protocol" : "host_tool",
      },
    });
  }

  finish(report: ExecutionReport): void {
    this.complete(executionOutcome(report.result), report.calls);
  }

  failed(cause: unknown): void {
    this.complete(
      { "gw.execution.outcome": "infrastructure_error" },
      cause instanceof SandboxExecutionError ? cause.calls : [],
    );
  }

  private complete(outcome: ExecutionOutcome, calls: ExecutionReport["calls"]) {
    const durationMs = Math.max(0, performance.now() - this.started);
    let completed = 0;
    let interrupted = 0;
    for (const call of calls) {
      if (call.status === "completed") completed++;
      else if (call.status === "interrupted") interrupted++;
    }

    const attributes = {
      ...this.attributes,
      ...outcome,
      "gw.execution.duration_ms": durationMs,
      "gw.execution.calls.total": calls.length,
      "gw.execution.calls.completed": completed,
      "gw.execution.calls.interrupted": interrupted,
      ...(outcome["gw.execution.outcome"] === "success" ||
      outcome["gw.execution.outcome"] === "cancelled"
        ? {}
        : { "error.type": outcome["gw.execution.outcome"] }),
    };

    this.logger.emit({ name: "gw.execution.finished", attributes });
  }
}
