import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Configuration,
  fileSecretStore,
  inspectAuth,
  login,
  probeRemoteOAuth,
} from "codemode-mcp-gateway";
import { configuration } from "./support/configuration.ts";
import { memoryCredentials, oauthFixture } from "./support/oauth.ts";

describe("inspectAuth", () => {
  test("reports OAuth, secret, and env readiness per server without exposing values", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmg-auth-status-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));

    const secrets = fileSecretStore({ directory: join(root, "secrets") });
    await secrets.set("present_key", "secret-123");

    const authorized = memoryCredentials({
      version: 1,
      upstreamUrl: "https://authorized.example/mcp",
      issuer: "https://auth.example",
      resource: "https://authorized.example/mcp",
      redirectUri: "http://127.0.0.1:4321/callback",
      client: { client_id: "client-1" },
      authorization: {
        status: "authorized",
        tokens: { access_token: "token-1", token_type: "bearer", refresh_token: "refresh-1" },
        receivedAt: Date.now(),
      },
    });

    const empty = memoryCredentials();

    const config = Configuration.parse({
      mcp: {
        servers: {
          notion: { type: "remote", url: "https://authorized.example/mcp", oauth: {} },
          linear: { type: "remote", url: "https://needs-login.example/mcp", oauth: {} },
          github: {
            type: "local",
            command: ["npx", "-y", "github"],
            environment: { TOKEN: "{secret:missing_key}", EXTRA: "{secret:present_key}" },
          },
          db: {
            type: "local",
            command: ["bun", "db.ts"],
            environment: { DB_URL: "{env:DB_URL}" },
          },
          plain: { type: "local", command: ["bun", "plain.ts"] },
        },
      },
    });

    const report = await inspectAuth(config, {
      secrets,
      environment: {},
      store: (connection) => (connection.id === "notion" ? authorized.store : empty.store),
    });

    expect(report).toEqual([
      {
        server: "notion",
        type: "remote",
        disabled: false,
        oauth: { status: "authorized", hasRefreshToken: true },
        env: [],
        secrets: [],
        ready: true,
      },
      {
        server: "linear",
        type: "remote",
        disabled: false,
        oauth: { status: "needs-login", hasRefreshToken: false },
        env: [],
        secrets: [],
        ready: false,
        nextAction: "gw auth login linear",
      },
      {
        server: "github",
        type: "local",
        disabled: false,
        env: [],
        secrets: [
          { name: "missing_key", present: false },
          { name: "present_key", present: true },
        ],
        ready: false,
        nextAction: "gw auth set missing_key",
      },
      {
        server: "db",
        type: "local",
        disabled: false,
        env: [{ name: "DB_URL", present: false }],
        secrets: [],
        ready: false,
        nextAction: "export DB_URL=...",
      },
      {
        server: "plain",
        type: "local",
        disabled: false,
        env: [],
        secrets: [],
        ready: true,
      },
    ]);
  });
});

describe("probeRemoteOAuth", () => {
  test("detects OAuth discovery and DCR capability from a 401 challenge", async () => {
    await using upstream = await oauthFixture();
    const probe = await probeRemoteOAuth(upstream.url);

    expect(probe).toMatchObject({ kind: "oauth", registrationSupported: true });
  });

  test("distinguishes non-OAuth endpoints", async () => {
    using openServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
    });

    expect(await probeRemoteOAuth(openServer.url.href)).toEqual({ kind: "open" });
  });
});

describe("login enhancements", () => {
  test("supports pre-registered OAuth clientId without dynamic client registration", async () => {
    await using upstream = await oauthFixture({ registration: false });

    await using config = await configuration({
      type: "remote",
      url: upstream.url,
      oauth: { clientId: "pre-registered-client" },
    });

    const memory = memoryCredentials();

    const result = await login(config.path, {
      store: () => memory.store,
      lockDirectory: config.lockDirectory,
      authorize: async (url) => {
        await fetch(await upstream.authorize(url));
      },
    });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(upstream.registrations).toBe(0);
    expect(memory.record?.client.client_id).toBe("pre-registered-client");
  });

  test("force re-auth registers a fresh DCR client instead of reusing the prior one", async () => {
    await using upstream = await oauthFixture();

    await using config = await configuration({
      type: "remote",
      url: upstream.url,
      oauth: {},
    });

    const memory = memoryCredentials();

    const options = {
      store: () => memory.store,
      lockDirectory: config.lockDirectory,
      authorize: async (url: URL) => {
        await fetch(await upstream.authorize(url));
      },
    };

    expect(await login(config.path, options)).toEqual({ ok: true, value: undefined });
    expect(upstream.registrations).toBe(1);

    expect(await login(config.path, { ...options, force: true })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(upstream.registrations).toBe(2);
  });

  test("enables oauth in config.json when logging into a remote server that omitted oauth", async () => {
    await using upstream = await oauthFixture();

    await using config = await configuration({
      type: "remote",
      url: upstream.url,
    });

    const memory = memoryCredentials();

    const result = await login(config.path, {
      server: "notes",
      store: () => memory.store,
      lockDirectory: config.lockDirectory,
      authorize: async (url) => {
        await fetch(await upstream.authorize(url));
      },
    });

    expect(result).toEqual({ ok: true, value: undefined });
    const updated: unknown = JSON.parse(await readFile(config.path, "utf8"));
    expect(updated).toMatchObject({ mcp: { servers: { notes: { oauth: {} } } } });
  });
});
