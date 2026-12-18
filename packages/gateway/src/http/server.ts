import { createHash, timingSafeEqual } from "node:crypto";
import {
  WebStandardStreamableHTTPServerTransport,
  type McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Gateway } from "../gateway.ts";
import { httpCredential } from "./token.ts";
import type { HttpStatus } from "./protocol.ts";
import type { SessionCloseReason } from "../observability/events.ts";

const optionsSchema = z.strictObject({
  port: z.number().int().min(0).max(65535),
  orphanGraceMs: z.number().int().positive().default(60_000),
  bearerToken: httpCredential,
});

export type HttpOptions = z.input<typeof optionsSchema>;
export type HttpListenResult =
  | { ok: true; server: GatewayHttpServer }
  | {
      ok: false;
      error: { kind: "invalid-options" | "address-in-use" | "listen-failed"; message: string };
    };

type Session = {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  requests: number;
  lastActivity: number;
  closing?: Promise<void>;
  state: { reason: SessionCloseReason };
};

/** Borrows the gateway; owns only the HTTP listener and its MCP sessions. */
export class GatewayHttpServer implements AsyncDisposable {
  readonly url: URL;
  readonly instanceId: string;
  private readonly listener: Bun.Server<undefined>;
  private readonly sessions = new Map<string, Session>();
  private readonly owned = new Set<Session>();
  private readonly retiring = new Set<Promise<void>>();
  private readonly tokenHash: Buffer;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly started = performance.now();
  private closing: Promise<void> | undefined;
  private stopped = false;
  private fatal: { cause: unknown } | undefined;
  private readonly fault = Promise.withResolvers<unknown>();

  private constructor(
    private readonly gateway: Gateway,
    options: z.output<typeof optionsSchema>,
  ) {
    this.instanceId = gateway.instanceId;
    this.tokenHash = digest(options.bearerToken);
    this.listener = Bun.serve({
      hostname: "127.0.0.1",
      port: options.port,
      // MCP event streams and executions can legitimately be quiet for longer
      // than Bun's default socket idle timeout. Gateway execution deadlines remain.
      idleTimeout: 0,
      fetch: (request) => this.handle(request),
      error: () => new Response("Internal server error", { status: 500 }),
    });
    this.url = new URL("/mcp", this.listener.url);
    this.timer = setInterval(
      () => {
        const now = performance.now();
        for (const session of this.owned) {
          if (session.requests === 0 && now - session.lastActivity >= options.orphanGraceMs) {
            void this.retire(session, "idle").catch((cause: unknown) => {
              this.fail(cause);
            });
          }
        }
      },
      Math.min(options.orphanGraceMs, 10_000),
    );
    this.timer.unref();
  }

  static async listen(gateway: Gateway, options: HttpOptions): Promise<HttpListenResult> {
    const parsed = optionsSchema.safeParse(options);
    if (!parsed.success)
      return {
        ok: false,
        error: {
          kind: "invalid-options",
          message:
            "Invalid HTTP options: use a valid port and a private bearer token of 32–256 letters, digits, underscores, or hyphens.",
        },
      };

    try {
      return { ok: true, server: new GatewayHttpServer(gateway, parsed.data) };
    } catch (cause) {
      if (cause instanceof Error && "code" in cause) {
        if (cause.code === "EADDRINUSE")
          return {
            ok: false,
            error: {
              kind: "address-in-use",
              message: `Port ${parsed.data.port} is already in use. Stop the owning service or select a different service port.`,
            },
          };

        if (cause.code === "EACCES")
          return {
            ok: false,
            error: {
              kind: "listen-failed",
              message: "The operating system denied access to the service port.",
            },
          };
      }

      throw cause;
    }
  }

  /** Host infrastructure failures remain private and require shutting down this host. */
  get failure(): Promise<unknown> {
    return this.fault.promise;
  }

  close(): Promise<void> {
    this.stopped = true;
    this.closing ??= Promise.resolve().then(() => this.dispose());

    return this.closing;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get("host") !== this.url.host)
      return new Response("Invalid host", { status: 403 });

    const origin = request.headers.get("origin");
    if (origin !== null && origin !== this.url.origin)
      return new Response("Origin not allowed", { status: 403 });

    if (url.pathname === "/health" && request.method === "GET") return new Response("ok");

    const authorization = request.headers.get("authorization");
    const submitted = authorization?.match(/^Bearer +([A-Za-z0-9_-]+)$/i)?.[1];

    // Hash both tokens to equal-length buffers: timingSafeEqual rejects unequal lengths.
    if (submitted === undefined || !timingSafeEqual(digest(submitted), this.tokenHash)) {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "www-authenticate": 'Bearer realm="codemode-mcp-gateway"' },
      });
    }

    if (this.stopped) return new Response("Service is stopping", { status: 503 });

    if (url.pathname === "/status" && request.method === "GET") {
      return Response.json({
        service: {
          ready: true,
          pid: process.pid,
          instanceId: this.instanceId,
          uptimeMs: Math.round(performance.now() - this.started),
        },
        sessions: this.sessions.size,
        upstreams: this.gateway.status(),
      } satisfies HttpStatus);
    }

    if (url.pathname === "/tools" && request.method === "GET")
      return Response.json(this.gateway.listTools());

    if (url.pathname === "/reconnect" && request.method === "POST")
      return Response.json({ upstreams: await this.gateway.reconnect() });

    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });

    if (!["GET", "POST", "DELETE"].includes(request.method))
      return new Response("Method not allowed", {
        status: 405,
        headers: { allow: "GET, POST, DELETE" },
      });

    const id = request.headers.get("mcp-session-id");
    if (id !== null) {
      const session = this.sessions.get(id);
      if (session === undefined || session.closing !== undefined)
        return rpcError(404, -32001, "Session not found");

      return this.dispatch(session, request);
    }

    if (request.method !== "POST") return rpcError(400, -32000, "Initialize an MCP session first");

    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      return rpcError(400, -32700, "Invalid JSON request");
    }

    const message = z
      .object({ method: z.string(), id: z.union([z.string(), z.number(), z.null()]).optional() })
      .safeParse(body);

    if (!message.success) return rpcError(400, -32600, "Invalid MCP request");

    // An optional protocol probe must fail as a method, not tear down the client
    // before it has an opportunity to use the supported initialize handshake.
    if (message.data.method !== "initialize")
      return rpcError(200, -32601, "Method not found", message.data.id ?? null);

    if (this.stopped) return new Response("Service is stopping", { status: 503 });

    const binding: { session?: Session; reason: SessionCloseReason } = {
      reason: "initialization_failed",
    };

    const server = this.gateway.createServer({
      transport: "http",
      closeReason: () => binding.reason,
    });

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (sessionId) => {
        if (binding.session !== undefined) this.sessions.set(sessionId, binding.session);
      },
      onsessionclosed: () => {
        if (binding.session !== undefined) return this.retire(binding.session, "client");
      },
    });

    const session: Session = {
      server,
      transport,
      requests: 0,
      lastActivity: performance.now(),
      state: binding,
    };

    binding.session = session;

    this.owned.add(session);
    try {
      await server.connect(transport);
      if (this.stopped) {
        await this.retire(session);

        return new Response("Service is stopping", { status: 503 });
      }

      const onClose = transport.onclose;
      transport.onclose = () => {
        try {
          onClose?.();
        } finally {
          void this.retire(session, "transport").catch((cause: unknown) => {
            this.fail(cause);
          });
        }
      };

      const response = await this.dispatch(session, request);
      if (transport.sessionId === undefined) await this.retire(session);

      return response;
    } catch (cause) {
      this.fail(cause);
      await this.retire(session);

      return rpcError(500, -32603, "MCP session initialization failed");
    }
  }

  private async dispatch(session: Session, request: Request): Promise<Response> {
    // Returning response headers does not finish an SSE stream. Keep the session
    // active until the body ends, fails, or is cancelled, or the request aborts.
    session.requests++;
    let finished = false;

    // Abort and stream completion can both arrive; decrement the active count only once.
    const finish = () => {
      if (finished) return;

      finished = true;
      session.requests--;
      session.lastActivity = performance.now();
      request.signal.removeEventListener("abort", finish);
    };

    request.signal.addEventListener("abort", finish, { once: true });
    if (request.signal.aborted) finish();

    let response: Response;
    try {
      response = await session.transport.handleRequest(request);
    } catch (cause) {
      finish();
      this.fail(cause);

      return rpcError(500, -32603, "MCP request failed");
    }

    if (response.body === null || !isEventStream(response)) {
      finish();

      return response;
    }

    const reader = response.body.getReader();

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            finish();
            controller.close();

            return;
          }

          const value: unknown = chunk.value;
          if (!(value instanceof Uint8Array))
            throw new TypeError("Invalid MCP response stream chunk.");

          controller.enqueue(value);
        } catch (cause) {
          finish();
          controller.error(cause);
        }
      },
      async cancel(reason: unknown) {
        finish();
        await reader.cancel(reason);
      },
    });

    return new Response(body, { status: response.status, headers: response.headers });
  }

  private retire(
    session: Session,
    reason: SessionCloseReason = "initialization_failed",
  ): Promise<void> {
    if (session.closing === undefined) session.state.reason = reason;

    // Publish the shared closing promise before server.close() can reenter via callbacks.
    session.closing ??= Promise.resolve().then(async () => {
      const id = session.transport.sessionId;
      if (id !== undefined) this.sessions.delete(id);

      try {
        await session.server.close();
      } finally {
        this.owned.delete(session);
      }
    });
    const closing = session.closing;
    this.retiring.add(closing);
    // Keep rejected promises tracked after the session leaves owned, so shutdown
    // still reports their cleanup failures.
    void closing.then(
      () => this.retiring.delete(closing),
      (cause: unknown) => {
        this.fail(cause);
      },
    );

    return closing;
  }

  private async dispose() {
    clearInterval(this.timer);
    const stopping = this.listener.stop(false);
    const pending = [...this.owned].map((session) => this.retire(session, "shutdown"));
    const results = await Promise.allSettled(new Set([...pending, ...this.retiring]));
    await this.listener.stop(true);
    await stopping;

    const errors: unknown[] = [];
    for (const result of results) if (result.status === "rejected") errors.push(result.reason);

    if (this.fatal !== undefined && !errors.includes(this.fatal.cause))
      errors.push(this.fatal.cause);

    if (errors.length > 0) throw new AggregateError(errors, "HTTP session cleanup failed.");
  }

  private fail(cause: unknown) {
    this.fatal ??= { cause };
    this.stopped = true;
    this.fault.resolve(cause);
  }
}

function isEventStream(response: Response): boolean {
  const contentType = response.headers.get("content-type");

  return (
    contentType !== null &&
    contentType.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream"
  );
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function rpcError(
  status: number,
  code: number,
  message: string,
  id: string | number | null = null,
) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });
}
