import { describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyClientConfig,
  extractImportedSecrets,
  readClientServers,
  renderClientConfig,
} from "codemode-mcp-gateway";

describe("client import", () => {
  test("reads OpenCode JSONC, Claude Code JSON, and Codex TOML while skipping gw itself", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmg-client-import-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));

    const opencodePath = join(root, "opencode", "opencode.jsonc");
    await mkdir(join(root, "opencode"), { recursive: true });
    await writeFile(
      opencodePath,
      `{
        // Comment that must not break parsing
        "mcp": {
          "servers": {
            "codemode-mcp-gateway": { "type": "local", "command": ["gw", "serve", "--transport", "stdio"] },
            "notion": { "type": "remote", "url": "https://mcp.notion.com/mcp", "oauth": {}, },
            "docs": { "type": "local", "command": ["npx", "-y", "docs-mcp"], "environment": { "API_KEY": "secret-123" } },
          },
        },
      }`,
    );

    const claudePath = join(root, ".claude.json");
    await writeFile(
      claudePath,
      JSON.stringify({
        theme: "dark",
        mcpServers: {
          "codemode-mcp-gateway": { type: "stdio", command: "gw", args: ["serve"] },
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_raw_token" },
          },
          linear: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            headers: { Authorization: "Bearer lin_raw_key" },
          },
        },
      }),
    );

    const codexPath = join(root, ".codex", "config.toml");
    await mkdir(join(root, ".codex"), { recursive: true });
    await writeFile(
      codexPath,
      [
        'model = "gpt-5"',
        "",
        "[mcp_servers.codemode-mcp-gateway]",
        'command = "gw"',
        'args = ["serve", "--transport", "stdio"]',
        "",
        "[mcp_servers.local_db]",
        'command = "bun"',
        'args = ["db.ts"]',
        "",
        "[mcp_servers.local_db.env]",
        'DB_PASSWORD = "pw-secret"',
      ].join("\n"),
    );

    const openCode = await readClientServers("opencode", { targetPath: opencodePath });
    expect(openCode.servers).toEqual([
      {
        name: "notion",
        client: "opencode",
        server: { type: "remote", url: "https://mcp.notion.com/mcp", oauth: {} },
      },
      {
        name: "docs",
        client: "opencode",
        server: {
          type: "local",
          command: ["npx", "-y", "docs-mcp"],
          environment: { API_KEY: "secret-123" },
        },
      },
    ]);

    const claude = await readClientServers("claude", { targetPath: claudePath });
    expect(claude.servers.map((entry) => entry.name)).toEqual(["github", "linear"]);

    const codex = await readClientServers("codex", { targetPath: codexPath });
    expect(codex.servers).toEqual([
      {
        name: "local_db",
        client: "codex",
        server: {
          type: "local",
          command: ["bun", "db.ts"],
          environment: { DB_PASSWORD: "pw-secret" },
        },
      },
    ]);
  });

  test("extracts literal secrets into {secret:...} templates while leaving existing templates intact", () => {
    const local = extractImportedSecrets("github", {
      type: "local",
      command: ["npx", "github"],
      environment: {
        GITHUB_TOKEN: "ghp_12345",
        LOG_LEVEL: "info",
        ALREADY_ENV: "{env:MY_TOKEN}",
      },
    });

    expect(local.server).toEqual({
      type: "local",
      command: ["npx", "github"],
      environment: {
        GITHUB_TOKEN: "{secret:github_github_token}",
        LOG_LEVEL: "info",
        ALREADY_ENV: "{env:MY_TOKEN}",
      },
    });
    expect(local.secrets).toEqual([
      { secretName: "github_github_token", field: "GITHUB_TOKEN", value: "ghp_12345" },
    ]);

    const remote = extractImportedSecrets("linear", {
      type: "remote",
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer lin_secret_99" },
    });

    expect(remote.server).toEqual({
      type: "remote",
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer {secret:linear_authorization}" },
    });
    expect(remote.secrets).toEqual([
      { secretName: "linear_authorization", field: "Authorization", value: "lin_secret_99" },
    ]);
  });
});

describe("client connect", () => {
  test("renders zero-secret stdio snippets for OpenCode, Claude Code, and Codex", () => {
    const opencode = renderClientConfig("opencode", { transport: "stdio", executable: "gw" });
    expect(JSON.parse(opencode.snippet)).toEqual({
      mcp: {
        servers: {
          "codemode-mcp-gateway": {
            type: "local",
            command: ["gw", "serve", "--transport", "stdio"],
          },
        },
      },
    });

    const claude = renderClientConfig("claude", { transport: "stdio", executable: "gw" });
    expect(JSON.parse(claude.snippet)).toEqual({
      mcpServers: {
        "codemode-mcp-gateway": {
          type: "stdio",
          command: "gw",
          args: ["serve", "--transport", "stdio"],
        },
      },
    });

    const codex = renderClientConfig("codex", { transport: "stdio", executable: "gw" });
    expect(codex.snippet).toContain("[mcp_servers.codemode-mcp-gateway]");
    expect(codex.snippet).toContain('command = "gw"');
    expect(codex.snippet).toContain('args = ["serve", "--transport", "stdio"]');
  });

  test("applies config merges while preserving unrelated keys, TOML sections, and dotfile symlinks", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmg-client-apply-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));

    // Symlinked OpenCode config
    const dotfileOpenCode = join(root, "dotfile-opencode.json");
    const linkedOpenCode = join(root, "opencode.json");
    await writeFile(
      dotfileOpenCode,
      JSON.stringify({
        theme: "dark",
        mcp: { servers: { keep: { type: "local", command: ["a"] } } },
      }),
    );
    await symlink(dotfileOpenCode, linkedOpenCode);

    await applyClientConfig("opencode", {
      transport: "stdio",
      executable: "gw",
      targetPath: linkedOpenCode,
    });

    expect((await lstat(linkedOpenCode)).isSymbolicLink()).toBe(true);
    const mergedOpenCode: unknown = JSON.parse(await readFile(dotfileOpenCode, "utf8"));
    expect(mergedOpenCode).toEqual({
      theme: "dark",
      mcp: {
        servers: {
          keep: { type: "local", command: ["a"] },
          "codemode-mcp-gateway": {
            type: "local",
            command: ["gw", "serve", "--transport", "stdio"],
          },
        },
      },
    });

    // Codex TOML replacement without touching other sections
    const codexPath = join(root, "config.toml");
    await writeFile(
      codexPath,
      [
        'model = "gpt-5"',
        "",
        "[mcp_servers.codemode-mcp-gateway]",
        'url = "http://127.0.0.1:4791/mcp"',
        "",
        "[mcp_servers.other]",
        'command = "other"',
      ].join("\n"),
    );

    await applyClientConfig("codex", {
      transport: "stdio",
      executable: "gw",
      targetPath: codexPath,
    });

    const mergedCodex = Bun.TOML.parse(await readFile(codexPath, "utf8"));
    expect(mergedCodex).toEqual({
      model: "gpt-5",
      mcp_servers: {
        "codemode-mcp-gateway": {
          command: "gw",
          args: ["serve", "--transport", "stdio"],
        },
        other: {
          command: "other",
        },
      },
    });
  });
});
