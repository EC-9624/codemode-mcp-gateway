import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileSecretStore } from "codemode-mcp-gateway";
import { main } from "../src/cli/main.ts";
import { oauthFixture } from "./support/oauth.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const upstreamFixture = fileURLToPath(new URL("./fixtures/gateway-upstream.ts", import.meta.url));

describe("redesigned CLI user workflow", () => {
  test("add auto-detects OAuth on a remote server and writes clean config.json", async () => {
    await using env = await workspace();
    await using upstream = await oauthFixture();

    const added = await env.run(["add", "notion", upstream.url, "--no-login"]);

    expect(added.code).toBe(0);
    expect(added.stdout).toContain("Saved remote server notion");
    expect(added.stdout).toContain("Next: gw auth login notion");

    const saved: unknown = JSON.parse(await readFile(env.config, "utf8"));
    expect(saved).toEqual({
      mcp: {
        servers: {
          notion: {
            type: "remote",
            url: upstream.url,
            oauth: {},
          },
        },
      },
    });

    const auth = await env.run(["auth", "--json"]);
    expect(auth.code).toBe(0);
    expect(JSON.parse(auth.stdout)).toMatchObject({
      ok: true,
      servers: [
        {
          server: "notion",
          ready: false,
          oauth: { status: "needs-login" },
          nextAction: "gw auth login notion",
        },
      ],
    });
  });

  test("add local server with --secret, store secret via stdin, then remove server", async () => {
    await using env = await workspace();

    const added = await env.run([
      "add",
      "math",
      "--secret",
      "API_TOKEN=math_token",
      "--env",
      "MODE=read",
      "--",
      process.execPath,
      upstreamFixture,
    ]);

    expect(added.code).toBe(0);
    expect(added.stdout).toContain("Next: gw auth set math_token");

    const saved: unknown = JSON.parse(await readFile(env.config, "utf8"));
    expect(saved).toEqual({
      mcp: {
        servers: {
          math: {
            type: "local",
            command: [process.execPath, upstreamFixture],
            environment: {
              MODE: "read",
              API_TOKEN: "{secret:math_token}",
            },
          },
        },
      },
    });

    // Missing secret shows up in `gw status` offline fallback
    const beforeSecret = await env.run(["status", "--json"]);
    expect(beforeSecret.code).toBe(0);
    expect(JSON.parse(beforeSecret.stdout)).toMatchObject({
      ok: true,
      mode: "offline",
      servers: [{ server: "math", ready: false, nextAction: "gw auth set math_token" }],
    });

    // Store secret via piped stdin using the real CLI subprocess
    const setChild = Bun.spawn(
      [
        process.execPath,
        "--conditions=development",
        cli,
        "auth",
        "set",
        "math_token",
        "--config",
        env.config,
      ],
      {
        stdin: new Response("super-secret-value\n"),
        stdout: "pipe",
        stderr: "pipe",
        env: env.processEnv,
      },
    );

    const [setOut, setCode] = await Promise.all([
      new Response(setChild.stdout).text(),
      setChild.exited,
    ]);

    expect(setCode).toBe(0);
    expect(setOut).toContain('Stored private secret "math_token"');

    const stored = await fileSecretStore({ directory: env.secretsDir }).get("math_token");
    expect(stored).toEqual({ ok: true, value: "super-secret-value" });

    // Doctor verifies config + secret + live upstream connectivity
    const doctor = await env.run(["doctor", "--json"]);
    expect(doctor.code).toBe(0);
    expect(JSON.parse(doctor.stdout)).toMatchObject({
      ok: true,
      checks: [{ server: "math", state: "connected", authReady: true, ok: true }],
    });

    // Test BM25 search directly from CLI with --probe
    const search = await env.run(["tools", "search", "add", "--probe", "--json"]);
    expect(search.code).toBe(0);
    expect(search.stdout).toContain('"name":"math.add"');
    expect(JSON.parse(search.stdout)).toMatchObject({ ok: true, query: "add" });

    // Remove server and secret cleanly
    expect((await env.run(["remove", "math"])).code).toBe(0);
    expect(JSON.parse(await readFile(env.config, "utf8"))).toEqual({ mcp: { servers: {} } });
    expect((await env.run(["auth", "unset", "math_token"])).code).toBe(0);
  });

  test("import extracts literal secrets into private storage and keeps config.json dotfile-safe", async () => {
    await using env = await workspace();
    const claudeFile = join(env.root, ".claude.json");
    await writeFile(
      claudeFile,
      JSON.stringify({
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "github-mcp"],
            env: { GITHUB_TOKEN: "ghp_imported_literal_secret", LOG_LEVEL: "info" },
          },
        },
      }),
    );

    const imported = await env.run(["import", "claude", "--file", claudeFile, "--all"]);

    expect(imported.code).toBe(0);
    expect(imported.stdout).toContain("Imported 1 server(s)");
    expect(imported.stdout).toContain("Extracted 1 literal secret(s)");

    const configText = await readFile(env.config, "utf8");
    expect(configText).not.toContain("ghp_imported_literal_secret");
    expect(JSON.parse(configText)).toMatchObject({
      mcp: {
        servers: {
          github: {
            environment: {
              GITHUB_TOKEN: "{secret:github_github_token}",
              LOG_LEVEL: "info",
            },
          },
        },
      },
    });

    const stored = await fileSecretStore({ directory: env.secretsDir }).get("github_github_token");
    expect(stored).toEqual({ ok: true, value: "ghp_imported_literal_secret" });
  });

  test("connect prints zero-secret stdio config by default and merges on --apply --yes", async () => {
    await using env = await workspace();
    const clientFile = join(env.root, "opencode.json");
    await writeFile(clientFile, JSON.stringify({ theme: "dark" }));

    const printed = await env.run(["connect", "opencode", "--file", clientFile]);
    expect(printed.code).toBe(0);
    expect(printed.stdout).toContain("codemode-mcp-gateway");
    expect(printed.stdout).toContain("--transport");
    expect(JSON.parse(await readFile(clientFile, "utf8"))).toEqual({ theme: "dark" });

    // Refuses non-interactive --apply without --yes
    const refused = await env.run(["connect", "opencode", "--file", clientFile, "--apply"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("--yes");

    const applied = await env.run([
      "connect",
      "opencode",
      "--file",
      clientFile,
      "--apply",
      "--yes",
    ]);

    expect(applied.code).toBe(0);
    const merged: unknown = JSON.parse(await readFile(clientFile, "utf8"));
    expect(merged).toEqual({
      theme: "dark",
      mcp: {
        servers: {
          "codemode-mcp-gateway": {
            type: "local",
            command: ["gw", "serve", "--transport", "stdio"],
          },
        },
      },
    });
  });
});

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "cmg-workflow-"));
  const configHome = join(root, "config");
  const stateHome = join(root, "state");
  const config = join(configHome, "codemode-mcp-gateway", "config.json");
  const secretsDir = join(stateHome, "codemode-mcp-gateway", "secrets");

  const processEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    XDG_CONFIG_HOME: configHome,
    XDG_STATE_HOME: stateHome,
    GW_HTTP_TOKEN: undefined,
  };

  return {
    root,
    config,
    secretsDir,
    processEnv,
    async run(args: readonly string[]) {
      const stdout: string[] = [];
      const stderr: string[] = [];

      const previous = {
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        XDG_STATE_HOME: process.env.XDG_STATE_HOME,
        GW_HTTP_TOKEN: process.env.GW_HTTP_TOKEN,
      };

      process.env.XDG_CONFIG_HOME = configHome;
      process.env.XDG_STATE_HOME = stateHome;
      delete process.env.GW_HTTP_TOKEN;

      using _out = spyOn(console, "log").mockImplementation((...parts) =>
        stdout.push(parts.map(String).join(" ") + "\n"),
      );

      using _err = spyOn(console, "error").mockImplementation((...parts) =>
        stderr.push(parts.map(String).join(" ") + "\n"),
      );

      try {
        const code = await main(args, {
          secrets: fileSecretStore({ directory: secretsDir }),
        });

        return { code, stdout: stdout.join(""), stderr: stderr.join("") };
      } finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    },
    async [Symbol.asyncDispose]() {
      await rm(root, { recursive: true, force: true });
    },
  };
}
