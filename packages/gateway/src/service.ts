import { dirname } from "node:path";
import type { CredentialOptions } from "./auth/credentials.ts";
import { readConfiguration, type Configuration } from "./config.ts";
import { Gateway } from "./gateway.ts";
import type { FailureType } from "./observability/events.ts";
import { Logger } from "./observability/logger.ts";

export type ServiceOptions = CredentialOptions & {
  signal?: AbortSignal;
  logger?: Logger;
};

type ShutdownReason = "signal" | "eof" | "failure" | "host";

type ServiceHost = {
  port?: number;
  failure?: Promise<unknown>;
  close(): Promise<void>;
};

type ServiceContext = {
  config: Configuration;
  gateway: Gateway;
  logger: Logger;
  stop: (reason?: ShutdownReason) => void;
  fail: (component: "http" | "stdio", errorType: FailureType) => void;
};

type ServiceOutcome =
  | { kind: "stopped" }
  | { kind: "gateway_failed"; cause: unknown }
  | { kind: "host_failed"; cause: unknown };

/**
 * Shared process lifetime for foreground stdio and HTTP services.
 * Owns configuration loading, logger setup, signal wiring, lifecycle events, and cleanup.
 */
export async function runService(
  path: string,
  transport: "http" | "stdio",
  options: ServiceOptions,
  hooks: {
    prepare?: () => Promise<void>;
    start: (context: ServiceContext) => Promise<ServiceHost>;
  },
): Promise<void> {
  options.signal?.throwIfAborted();
  const config = await readConfiguration(path);
  options.signal?.throwIfAborted();
  await hooks.prepare?.();
  options.signal?.throwIfAborted();

  await using cleanup = new AsyncDisposableStack();
  const logger = options.logger ?? (await Logger.fromEnvironment());
  const started = performance.now();
  let reason: ShutdownReason = "host";
  let failureLogged = false;

  const logFailure = (
    component: "http" | "stdio" | "gateway" | "cleanup",
    errorType: FailureType,
  ) => {
    if (failureLogged) return;

    failureLogged = true;
    logger.emit({
      name: "gw.service.failed",
      attributes: { "gw.component": component, "error.type": errorType },
    });
  };

  cleanup.defer(() =>
    logger.emit({
      name: "gw.service.stopped",
      attributes: {
        "gw.transport": transport,
        "gw.shutdown.reason": reason,
        "gw.service.duration_ms": performance.now() - started,
      },
    }),
  );

  const shutdown = new AbortController();
  const stopped = Promise.withResolvers<void>();

  const stop = (next?: ShutdownReason) => {
    if (!shutdown.signal.aborted) {
      if (next !== undefined) reason = next;
      else if (options.signal?.reason === "SIGINT" || options.signal?.reason === "SIGTERM")
        reason = "signal";
    }

    shutdown.abort();
    stopped.resolve();
  };

  const onHostAbort = () => stop();
  cleanup.defer(() => options.signal?.removeEventListener("abort", onHostAbort));
  options.signal?.addEventListener("abort", onHostAbort, { once: true });
  if (options.signal?.aborted) stop();

  for (const event of ["SIGINT", "SIGTERM"] as const) {
    const interrupted = () => stop("signal");
    process.on(event, interrupted);
    cleanup.defer(() => {
      process.off(event, interrupted);
    });
  }

  if (shutdown.signal.aborted) return;

  const gateway = new Gateway(config, dirname(path), {
    ...options,
    signal: shutdown.signal,
    logger,
  });

  // Gateway.fail() emits gw.service.failed before resolving gateway.failure.
  const gatewayFailed = gateway.failure.then(
    () => true,
    () => true,
  );

  cleanup.defer(async () => {
    try {
      await gateway.close();
    } catch (cause) {
      reason = "failure";
      if (!(await Promise.race([gatewayFailed, Promise.resolve(false)])))
        logFailure("cleanup", "cleanup");

      throw cause;
    }
  });

  let host: ServiceHost;
  try {
    host = await hooks.start({
      config,
      gateway,
      logger,
      stop,
      fail: (component, errorType) => {
        reason = "failure";
        logFailure(component, errorType);
      },
    });
  } catch (cause) {
    reason = "failure";
    logFailure(transport, "infrastructure");
    throw cause;
  }

  cleanup.defer(async () => {
    try {
      await host.close();
    } catch (cause) {
      reason = "failure";
      logFailure("cleanup", "cleanup");
      throw cause;
    }
  });

  if (shutdown.signal.aborted) return;

  const starting = gateway.start();
  logger.emit({
    name: "gw.service.started",
    attributes: {
      "gw.transport": transport,
      ...(host.port === undefined ? {} : { "server.port": host.port }),
      "process.pid": process.pid,
    },
  });

  const racers: Promise<ServiceOutcome>[] = [
    stopped.promise.then((): ServiceOutcome => ({ kind: "stopped" })),
    starting
      .then(
        () => gateway.failure,
        (cause: unknown) => cause,
      )
      .then((cause: unknown): ServiceOutcome => ({ kind: "gateway_failed", cause })),
  ];

  if (host.failure !== undefined)
    racers.push(
      host.failure.then((cause: unknown): ServiceOutcome => ({ kind: "host_failed", cause })),
    );

  try {
    const outcome = await Promise.race(racers);
    if (outcome.kind === "gateway_failed") {
      reason = "failure";
      failureLogged = true;
      throw outcome.cause;
    }

    if (outcome.kind === "host_failed") {
      reason = "failure";
      logFailure(transport, "infrastructure");
      throw outcome.cause;
    }
  } finally {
    stop();
  }
}
