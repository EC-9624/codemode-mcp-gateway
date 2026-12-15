import { describe, expect, spyOn, test } from "bun:test";
import { Client, InMemoryTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { SandboxExecutionError, type ExecutionReport } from "@codemode-mcp-gateway/codemode";
import { createCodemodeServer } from "@codemode-mcp-gateway/mcp";
import { connectMcp } from "./support/mcp.ts";
import { rejectionOf } from "./support/rejection.ts";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { setImmediate } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

describe("agent-facing MCP server", () => {
  test("close prevents a received request from starting its executor after shutdown", async () => {
    let executions = 0;

    const server = createCodemodeServer({
      execute: async () => {
        executions++;

        return { result: { ok: true, value: 42 }, calls: [] };
      },
    });

    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => server.close());
    const input = new PassThrough();
    const output = new PassThrough();
    cleanup.defer(() => {
      input.destroy();
      output.destroy();
    });
    server.server.onerror = () => {};

    await server.connect(new StdioServerTransport(input, output));
    const initialized = once(output, "data");
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "close-race", version: "0" },
        },
      }) + "\n",
    );
    await initialized;
    input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "execute", arguments: { code: "return 42;" } },
      }) + "\n",
    );
    await server.close();
    await setImmediate();

    expect(executions).toBe(0);
  });
  test.each([
    { name: "a plain string", value: "hello", text: "hello" },
    { name: "an empty string", value: "", text: "" },
    { name: "a boolean", value: false, text: "false" },
    { name: "null", value: null, text: "null" },
    { name: "undefined", value: undefined, text: "null" },
    { name: "an object", value: { count: 3 }, text: '{"count":3}' },
    { name: "an array", value: [1, 2], text: "[1,2]" },
  ])("renders $name without the execution envelope", async ({ value, text }) => {
    await using agent = await connectMcp(
      createCodemodeServer({
        execute: async () => ({ result: { ok: true, value }, calls: [] }),
      }),
    );

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "return value" },
    });

    expect(response).toEqual({ content: [{ type: "text", text }] });
  });

  test("keeps unexpected output formatter failures private without replaying execution", async () => {
    let executions = 0;
    const cause = new Error("Private formatting details");
    const diagnostics: Error[] = [];

    const server = createCodemodeServer({
      execute: async () => {
        executions++;

        return { result: { ok: true, value: 42 }, calls: [] };
      },
      formatOutput: async () => {
        throw cause;
      },
    });

    server.server.onerror = (error) => diagnostics.push(error);
    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "return 42" },
    });

    expect(response).toEqual({
      content: [
        { type: "text", text: "Execution completed, but its output could not be displayed." },
      ],
      isError: true,
    });
    expect(executions).toBe(1);
    expect(diagnostics[0]?.cause).toBe(cause);
  });

  test.each([
    { name: "a symbol", value: Symbol("non-json") },
    { name: "a function", value: () => {} },
  ])("reports $name return value as a presentation failure instead of null", async ({ value }) => {
    const diagnostics: Error[] = [];

    const server = createCodemodeServer({
      execute: async () => ({ result: { ok: true, value }, calls: [] }),
    });

    server.server.onerror = (error) => diagnostics.push(error);
    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "return value" },
    });

    expect(response).toEqual({
      content: [
        { type: "text", text: "Execution completed, but its output could not be displayed." },
      ],
      isError: true,
    });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.cause).toBeInstanceOf(TypeError);
  });

  const formattedCases: {
    name: string;
    report: ExecutionReport;
    input: string;
    expected: CallToolResult;
  }[] = [
    {
      name: "a successful result",
      report: { result: { ok: true, value: { count: 3 } }, calls: [] },
      input: '{"count":3}',
      expected: { content: [{ type: "text", text: 'formatted:{"count":3}' }] },
    },
    {
      name: "an error report",
      report: {
        result: { ok: false, error: { kind: "script", message: "Script failed" } },
        calls: [],
      },
      input: "Script failed",
      expected: { content: [{ type: "text", text: "formatted:Script failed" }], isError: true },
    },
  ];

  test.each(formattedCases)(
    "formats $name through formatOutput",
    async ({ report, input, expected }) => {
      const received: string[] = [];

      const server = createCodemodeServer({
        execute: async () => report,
        formatOutput: async (text) => {
          received.push(text);

          return `formatted:${text}`;
        },
      });

      await using agent = await connectMcp(server);

      const response = await agent.client.callTool({
        name: "execute",
        arguments: { code: "run" },
      });

      expect(received).toEqual([input]);
      expect(response).toEqual(expected);
    },
  );

  test("keeps output formatter failures on error reports private without replaying execution", async () => {
    let executions = 0;
    const cause = new Error("Private error formatting details");
    const diagnostics: Error[] = [];

    const server = createCodemodeServer({
      execute: async () => {
        executions++;

        return {
          result: { ok: false, error: { kind: "script", message: "Script failed" } },
          calls: [],
        };
      },
      formatOutput: async () => {
        throw cause;
      },
    });

    server.server.onerror = (error) => diagnostics.push(error);
    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "fail" },
    });

    expect(response).toEqual({
      content: [
        { type: "text", text: "Execution failed, and its error output could not be displayed." },
      ],
      isError: true,
    });
    expect(executions).toBe(1);
    expect(diagnostics[0]?.cause).toBe(cause);
  });

  test("advertises the application-supplied execute description", async () => {
    const server = createCodemodeServer({
      description: "Run the application's read-only workflow.",
      execute: async () => ({ result: { ok: true, value: null }, calls: [] }),
    });

    await using agent = await connectMcp(server);

    const listing = await agent.client.listTools();

    expect(listing.tools).toHaveLength(1);
    expect(listing.tools[0]?.description).toBe("Run the application's read-only workflow.");
  });

  test("closing one server leaves its borrowed executor usable by another server", async () => {
    const calls: string[] = [];

    const execute = async (code: string): Promise<ExecutionReport> => {
      calls.push(code);

      return { result: { ok: true, value: code }, calls: [] };
    };

    const first = createCodemodeServer({ execute });
    await using firstAgent = await connectMcp(first);
    await using secondAgent = await connectMcp(createCodemodeServer({ execute }));
    expect(await firstAgent.client.ping()).toEqual({});

    await first.close();

    const response = await secondAgent.client.callTool({
      name: "execute",
      arguments: { code: "still available" },
    });

    expect(response).toEqual({ content: [{ type: "text", text: "still available" }] });
    expect(calls).toEqual(["still available"]);
  });

  test("request cancellation reaches the injected executor", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const stopped = Promise.withResolvers<void>();
    const controller = new AbortController();

    const server = createCodemodeServer({
      execute: async (_code, { signal }) => {
        using listeners = new DisposableStack();
        const stop = () => stopped.resolve();
        signal.addEventListener("abort", stop, { once: true });
        listeners.defer(() => signal.removeEventListener("abort", stop));
        started.resolve(signal);
        await stopped.promise;

        return {
          result: { ok: false, error: { kind: "cancelled", message: "Execution cancelled." } },
          calls: [],
        };
      },
    });

    await using agent = await connectMcp(server);
    using cleanup = new DisposableStack();
    cleanup.defer(() => stopped.resolve());

    const request = rejectionOf(
      agent.client.callTool(
        {
          name: "execute",
          arguments: { code: "wait" },
        },
        { signal: controller.signal },
      ),
    );

    const signal = await started.promise;
    controller.abort();
    await stopped.promise;
    await request;

    expect(signal.aborted).toBe(true);
    expect(await agent.client.ping()).toEqual({});
  });

  test("advertises a strict code-only tool without assuming an execution engine", async () => {
    const server = createCodemodeServer({
      execute: async () => ({ result: { ok: true, value: null }, calls: [] }),
    });

    await using agent = await connectMcp(server);

    const listing = await agent.client.listTools();

    expect(listing.tools).toHaveLength(1);
    expect(listing.tools[0]).toMatchObject({
      name: "execute",
      inputSchema: {
        type: "object",
        properties: { code: { type: "string" } },
        required: ["code"],
        additionalProperties: false,
      },
    });
    expect(listing.tools[0]?.description).not.toContain("QuickJS");
    expect(listing.tools[0]?.description).not.toContain("searchTools");
  });

  test("passes submitted code and a live signal to the injected executor", async () => {
    const codes: string[] = [];
    const signals: AbortSignal[] = [];

    const server = createCodemodeServer({
      execute: async (code, { signal }) => {
        codes.push(code);
        signals.push(signal);

        return { result: { ok: true, value: code }, calls: [] };
      },
    });

    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "application execution" },
    });

    expect(response).toEqual({ content: [{ type: "text", text: "application execution" }] });
    expect(codes).toEqual(["application execution"]);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
  });

  test.each([
    ["missing code", {}],
    ["non-string code", { code: 42 }],
    ["resource override", { code: "return 42;", timeoutMs: 60_000 }],
  ])("rejects %s before invoking the executor", async (_name, args) => {
    let executions = 0;

    const server = createCodemodeServer({
      execute: async () => {
        executions++;

        return { result: { ok: true, value: 42 }, calls: [] };
      },
    });

    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({ name: "execute", arguments: args });

    expect(response.isError).toBe(true);
    expect(executions).toBe(0);
  });

  test("returns only the value without host bookkeeping or a redundant success flag", async () => {
    const call = {
      callId: 1,
      name: "read",
      status: "completed",
      privateBody: "private payload",
    } as const;

    const report = {
      result: { ok: true, value: 42 },
      calls: [call],
    } satisfies ExecutionReport;

    await using agent = await connectMcp(createCodemodeServer({ execute: async () => report }));

    const response = await agent.client.callTool({ name: "execute", arguments: { code: "read" } });

    expect(response).toEqual({ content: [{ type: "text", text: "42" }] });
    expect(JSON.stringify(response)).not.toContain("private payload");
  });

  test("does not infer execution failure from returned error-shaped data", async () => {
    const report = {
      result: { ok: true, value: { isError: true } },
      calls: [],
    } satisfies ExecutionReport;

    const server = createCodemodeServer({ execute: async () => report });
    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "return data" },
    });

    expect(response).toEqual({ content: [{ type: "text", text: '{"isError":true}' }] });
  });

  test("marks unsuccessful execution reports as errors", async () => {
    const report = {
      result: { ok: false, error: { kind: "script", message: "Script failed" } },
      calls: [],
    } satisfies ExecutionReport;

    await using agent = await connectMcp(createCodemodeServer({ execute: async () => report }));

    const response = await agent.client.callTool({ name: "execute", arguments: { code: "fail" } });

    expect(response.isError).toBe(true);
    expect(response.content).toEqual([{ type: "text", text: "Script failed" }]);
  });

  test("keeps synchronous executor exceptions private", async () => {
    const cause = new Error("Private executor details");

    const server = createCodemodeServer({
      execute: () => {
        throw cause;
      },
    });

    const diagnostics: Error[] = [];
    server.server.onerror = (error) => diagnostics.push(error);
    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({
      name: "execute",
      arguments: { code: "return 42;" },
    });

    expect(response.isError).toBe(true);
    expect(response.content).toEqual([{ type: "text", text: "Sandbox execution failed." }]);
    expect(JSON.stringify(response)).not.toContain("Private executor details");
    expect(diagnostics[0]?.cause).toBe(cause);
  });

  test("keeps infrastructure details and call records host-side", async () => {
    const failure = new SandboxExecutionError(
      [
        {
          callId: 1,
          name: "read",
          status: "completed",
        },
      ],
      new Error("Private worker credentials"),
    );

    let executions = 0;

    const server = createCodemodeServer({
      execute: async () => {
        executions++;

        throw failure;
      },
    });

    const diagnostics: Error[] = [];
    server.server.onerror = (error) => diagnostics.push(error);
    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({ name: "execute", arguments: { code: "read" } });

    expect(response.isError).toBe(true);
    expect(response).toEqual({
      content: [{ type: "text", text: "Sandbox execution failed." }],
      isError: true,
    });
    expect(JSON.stringify(response)).not.toContain("credentials");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.cause).toBe(failure);
    expect(executions).toBe(1);
  });

  test("preserves the controlled failure when diagnostics throw", async () => {
    const failure = new SandboxExecutionError(
      [{ callId: 1, name: "read", status: "interrupted", reason: "sandbox-error" }],
      new Error("Private infrastructure details"),
    );

    let executions = 0;

    const server = createCodemodeServer({
      execute: async () => {
        executions++;

        throw failure;
      },
    });

    server.server.onerror = () => {
      throw new Error("Private diagnostic output");
    };

    await using agent = await connectMcp(server);

    const response = await agent.client.callTool({ name: "execute", arguments: { code: "read" } });

    expect(response.isError).toBe(true);
    expect(response).toEqual({
      content: [{ type: "text", text: "Sandbox execution failed." }],
      isError: true,
    });
    expect(JSON.stringify(response)).not.toContain("Private");
    expect(executions).toBe(1);
  });

  test("close aborts the injected executor and awaits its cleanup", async () => {
    const started = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    const events: string[] = [];

    const server = createCodemodeServer({
      onClose: async () => {
        events.push("released presentation resources");
      },
      execute: async (_code, { signal }) => {
        using listeners = new DisposableStack();

        const stop = () => {
          events.push("aborted");
          aborted.resolve();
        };

        signal.addEventListener("abort", stop, { once: true });
        listeners.defer(() => {
          signal.removeEventListener("abort", stop);
          events.push("cleaned up");
        });
        started.resolve();
        await aborted.promise;
        await release.promise;

        return {
          result: { ok: false, error: { kind: "cancelled", message: "Execution cancelled." } },
          calls: [],
        };
      },
    });

    await using agent = await connectMcp(server);
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => release.resolve());
    cleanup.defer(() => aborted.resolve());
    agent.client.onclose = () => disconnected.resolve();

    const request = rejectionOf(
      agent.client.callTool({ name: "execute", arguments: { code: "wait" } }),
    );

    await started.promise;
    const closing = server.close();
    expect(server.close()).toBe(closing);
    const observedClose = closing.then(() => events.push("closed"));

    await aborted.promise;
    await disconnected.promise;

    // Let SDK teardown settle while executor cleanup is still deliberately blocked.
    expect(
      await Promise.race([closing.then(() => "closed"), Bun.sleep(0).then(() => "pending")]),
    ).toBe("pending");
    release.resolve();
    await observedClose;
    await request;
    expect(events).toEqual(["aborted", "cleaned up", "released presentation resources", "closed"]);
  });

  test("close awaits in-flight formatOutput before calling onClose", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const events: string[] = [];

    const server = createCodemodeServer({
      execute: async () => ({ result: { ok: true, value: "payload" }, calls: [] }),
      formatOutput: async (text) => {
        events.push("format-started");
        started.resolve();
        await release.promise;
        events.push("format-finished");

        return text;
      },
      onClose: async () => {
        events.push("onClose");
      },
    });

    await using agent = await connectMcp(server);
    using cleanup = new DisposableStack();
    cleanup.defer(() => release.resolve());

    const request = rejectionOf(
      agent.client.callTool({ name: "execute", arguments: { code: "return 'payload'" } }),
    );

    await started.promise;
    const closing = server.close();
    const observedClose = closing.then(() => events.push("closed"));

    expect(
      await Promise.race([closing.then(() => "closed"), Bun.sleep(0).then(() => "pending")]),
    ).toBe("pending");
    release.resolve();
    await observedClose;
    await request;

    expect(events).toEqual(["format-started", "format-finished", "onClose", "closed"]);
  });

  test("close skips formatOutput when shutdown aborts an in-flight execution", async () => {
    const started = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    let formatCalls = 0;

    const server = createCodemodeServer({
      execute: async (_code, { signal }) => {
        using listeners = new DisposableStack();
        const stop = () => aborted.resolve();
        signal.addEventListener("abort", stop, { once: true });
        listeners.defer(() => signal.removeEventListener("abort", stop));
        started.resolve();
        await aborted.promise;

        return { result: { ok: true, value: "late" }, calls: [] };
      },
      formatOutput: async (text) => {
        formatCalls++;

        return text;
      },
    });

    await using agent = await connectMcp(server);
    using cleanup = new DisposableStack();
    cleanup.defer(() => aborted.resolve());

    const request = rejectionOf(
      agent.client.callTool({ name: "execute", arguments: { code: "wait" } }),
    );

    await started.promise;
    await server.close();
    await request;

    expect(formatCalls).toBe(0);
  });

  test("close propagates an onClose error directly", async () => {
    const closeError = new Error("Presentation cleanup failed");

    const server = createCodemodeServer({
      execute: async () => ({ result: { ok: true, value: null }, calls: [] }),
      onClose: async () => {
        throw closeError;
      },
    });

    const rejected = await rejectionOf(server.close());

    expect(rejected.reason).toBe(closeError);
  });

  test("close runs onClose and propagates a transport close error directly", async () => {
    const transportError = new Error("Transport close failed");
    let onCloseCalls = 0;

    const server = createCodemodeServer({
      execute: async () => ({ result: { ok: true, value: null }, calls: [] }),
      onClose: async () => {
        onCloseCalls++;
      },
    });

    await using cleanup = new AsyncDisposableStack();
    const client = new Client({ name: "close-error-test", version: "0.0.0" });
    cleanup.defer(() => client.close());
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport, { timeout: 1_000 });
    using closeSpy = spyOn(serverTransport, "close").mockRejectedValueOnce(transportError);

    const rejected = await rejectionOf(server.close());

    expect(rejected.reason).toBe(transportError);
    expect(onCloseCalls).toBe(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  test("close combines transport close and onClose errors into an AggregateError", async () => {
    const transportError = new Error("Transport close failed");
    const onCloseError = new Error("Presentation cleanup failed");

    const server = createCodemodeServer({
      execute: async () => ({ result: { ok: true, value: null }, calls: [] }),
      onClose: async () => {
        throw onCloseError;
      },
    });

    await using cleanup = new AsyncDisposableStack();
    const client = new Client({ name: "aggregate-close-error-test", version: "0.0.0" });
    cleanup.defer(() => client.close());
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport, { timeout: 1_000 });
    using closeSpy = spyOn(serverTransport, "close").mockRejectedValueOnce(transportError);

    const rejected = await rejectionOf(server.close());

    expect(rejected.reason).toBeInstanceOf(AggregateError);

    if (!(rejected.reason instanceof AggregateError)) throw new Error("Expected AggregateError");

    expect(rejected.reason.message).toBe("MCP server cleanup failed.");
    expect(rejected.reason.errors).toEqual([transportError, onCloseError]);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
