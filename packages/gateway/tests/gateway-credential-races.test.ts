import { describe, expect, spyOn, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import {
  Configuration,
  Gateway,
  type CredentialStore,
  type GatewayOptions,
} from "codemode-mcp-gateway";
import { memoryCredentials, oauthFixture } from "./support/oauth.ts";
import { connect, within } from "./support/gateway.ts";
import { responseText, responseValue } from "./support/output.ts";

describe("gateway retired credential races", () => {
  test("a retired session's rejected save blocks a replacement initializing with the same grant", async () => {
    const failure = new Error("Private rotated-token persistence failure");
    const exceptions: unknown[] = [];

    await using race = await retiringGateway({
      refresh: () => undefined,
      store: (memory) => ({
        ...memory.store,
        async save() {
          throw failure;
        },
      }),
      onToolException: (exception) => exceptions.push(exception.cause),
    });

    const expired = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 1, b: 0 });' },
    });

    await within(race.held.promise);

    const failed = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 2, b: 0 });' },
    });

    await within(race.refreshing.promise);
    race.expire.resolve();
    await expired;
    race.clock.mockReturnValue(race.now + 60_000);
    await within(race.replacing.promise);
    race.failRefresh.resolve();
    expect(responseText(await failed)).toContain("Host tool failed.");
    race.publish.resolve();
    await within(race.denied.promise);

    expect(exceptions).toContain(failure);
    expect(race.gateway.status()).toMatchObject([
      { state: "needs-auth", error: { kind: "storage" } },
    ]);
    expect(race.handshakes).toBe(2);
    expect(race.upstream.refreshes).toBe(1);
  }, 10_000);

  test("session expiry cannot erase an uncertain refresh failure for unchanged credentials", async () => {
    let observing = false;
    const observed = Promise.withResolvers<void>();

    await using race = await retiringGateway({
      store: (memory) => ({
        ...memory.store,
        async load() {
          const loaded = await memory.store.load();
          if (observing) observed.resolve();

          return loaded;
        },
      }),
    });

    const expired = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 1, b: 0 });' },
    });

    await within(race.held.promise);

    const failed = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 2, b: 0 });' },
    });

    await within(race.refreshing.promise);
    race.expire.resolve();
    await expired;
    expect(race.gateway.status()).toMatchObject([{ state: "failed" }]);
    race.failRefresh.resolve();
    expect((await failed).isError).toBe(true);
    expect(race.gateway.status()).toMatchObject([{ state: "needs-auth" }]);

    // Advance beyond reconnect backoff; unchanged credentials must stay blocked on maintenance.
    race.clock.mockReturnValue(race.now + 60_000);
    observing = true;
    await within(observed.promise);
    await setImmediate();
    expect(race.connections).toBe(1);
    expect(race.handshakes).toBe(1);
    expect(race.upstream.refreshes).toBe(1);
    expect(race.gateway.status()).toMatchObject([{ state: "needs-auth" }]);

    await race.memory.store.save(race.upstream.credentials(race.now + 60_000));
    race.publish.resolve();
    await within(race.recovered.promise);

    const response = await race.agent.client.callTool({
      name: "execute",
      arguments: {
        code: 'return (await tools["notes.add"]({ a: 3, b: 4 })).structuredContent.sum;',
      },
    });

    expect(responseValue(response)).toBe(7);
    expect(race.upstream.refreshes).toBe(1);
  }, 10_000);

  test("a retired session's terminal failure blocks a replacement already initializing with the same grant", async () => {
    await using race = await retiringGateway();

    const expired = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 1, b: 0 });' },
    });

    await within(race.held.promise);

    const failed = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 2, b: 0 });' },
    });

    await within(race.refreshing.promise);
    race.expire.resolve();
    await expired;
    race.clock.mockReturnValue(race.now + 60_000);
    await within(race.replacing.promise);
    race.failRefresh.resolve();
    expect((await failed).isError).toBe(true);
    race.publish.resolve();
    await within(race.denied.promise);

    expect(race.gateway.status()).toMatchObject([{ state: "needs-auth" }]);
    expect(race.handshakes).toBe(2);
    expect(race.upstream.refreshes).toBe(1);
  }, 10_000);

  test("a retired session's terminal failure also retires a connected replacement using the same grant", async () => {
    await using race = await retiringGateway();

    const expired = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 1, b: 0 });' },
    });

    await within(race.held.promise);

    const failed = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 2, b: 0 });' },
    });

    await within(race.refreshing.promise);
    race.expire.resolve();
    await expired;
    race.clock.mockReturnValue(race.now + 60_000);
    await within(race.replacing.promise);
    race.publish.resolve();
    await within(race.recovered.promise);
    race.failRefresh.resolve();
    expect((await failed).isError).toBe(true);

    expect(race.gateway.status()).toMatchObject([{ state: "needs-auth" }]);
    expect(race.upstream.refreshes).toBe(1);
  }, 10_000);

  test("a retired session's terminal failure cannot invalidate a newer authorized grant", async () => {
    await using race = await retiringGateway();

    const expired = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 1, b: 0 });' },
    });

    await within(race.held.promise);

    const failed = race.agent.client.callTool({
      name: "execute",
      arguments: { code: 'return await tools["notes.add"]({ a: 2, b: 0 });' },
    });

    await within(race.refreshing.promise);
    race.expire.resolve();
    await expired;
    await race.memory.store.save(race.upstream.credentials(race.now + 60_000));
    race.clock.mockReturnValue(race.now + 60_000);
    await within(race.replacing.promise);
    race.publish.resolve();
    await within(race.recovered.promise);
    race.failRefresh.resolve();
    expect((await failed).isError).toBe(true);

    const response = await race.agent.client.callTool({
      name: "execute",
      arguments: {
        code: 'return (await tools["notes.add"]({ a: 3, b: 4 })).structuredContent.sum;',
      },
    });

    expect(race.gateway.status()).toMatchObject([{ state: "connected" }]);
    expect(responseValue(response)).toBe(7);
    expect(race.upstream.refreshes).toBe(1);
  }, 10_000);
});

/** Wire a started OAuth gateway with gated HTTP/refresh/replacement phases; tests own their ordering. */
async function retiringGateway(
  options: {
    refresh?: () => Response | undefined;
    store?: (memory: ReturnType<typeof memoryCredentials>) => CredentialStore;
    onToolException?: GatewayOptions["onToolException"];
  } = {},
) {
  await using setup = new AsyncDisposableStack();
  const now = Date.now();
  const clock = setup.use(spyOn(Date, "now").mockReturnValue(now));
  const held = Promise.withResolvers<void>();
  const expire = Promise.withResolvers<void>();
  const refreshing = Promise.withResolvers<void>();
  const failRefresh = Promise.withResolvers<void>();
  const replacing = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  let handshakes = 0;

  const refresh =
    options.refresh ?? (() => new Response("Private uncertain exchange", { status: 503 }));

  const upstream = setup.use(
    await oauthFixture({
      mcp: async (request) => {
        if (request.method !== "POST") return;

        const body: unknown = await request.clone().json();
        if (typeof body !== "object" || body === null || !("method" in body)) return;

        if (body.method === "initialize" && ++handshakes === 2) {
          replacing.resolve();
          await publish.promise;
        }

        if (body.method !== "tools/call" || !("params" in body)) return;

        const params = body.params;
        if (typeof params !== "object" || params === null || !("arguments" in params)) return;

        const args = params.arguments;
        if (typeof args !== "object" || args === null || !("a" in args)) return;

        if (args.a === 1) {
          held.resolve();
          await expire.promise;

          return new Response("Expired session", { status: 404 });
        }

        if (args.a === 2)
          return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      },
      refresh: async () => {
        refreshing.resolve();
        await failRefresh.promise;

        return refresh();
      },
    }),
  );

  const memory = memoryCredentials(upstream.credentials());
  const store = options.store?.(memory) ?? memory.store;
  const denied = Promise.withResolvers<void>();
  const recovered = Promise.withResolvers<void>();
  let connections = 0;

  const gateway = setup.use(
    new Gateway(
      Configuration.parse({
        mcp: { servers: { notes: { type: "remote", url: upstream.url, oauth: {} } } },
      }),
      ".",
      {
        store: () => store,
        lockDirectory: upstream.lockDirectory,
        ...(options.onToolException === undefined
          ? {}
          : { onToolException: options.onToolException }),
        onStatus: (status) => {
          if (status.state === "needs-auth") denied.resolve();

          if (status.state === "connected" && ++connections === 2) recovered.resolve();
        },
      },
    ),
  );

  await gateway.start();
  const agent = setup.use(await connect(gateway.createServer()));
  // Release gates first (LIFO) so agent and gateway shutdown never stall on an unreleased fixture.
  setup.defer(() => {
    expire.resolve();
    failRefresh.resolve();
    publish.resolve();
  });
  const cleanup = setup.move();

  return {
    upstream,
    held,
    expire,
    refreshing,
    failRefresh,
    replacing,
    publish,
    now,
    clock,
    memory,
    gateway,
    agent,
    denied,
    recovered,
    get handshakes() {
      return handshakes;
    },
    get connections() {
      return connections;
    },
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}
