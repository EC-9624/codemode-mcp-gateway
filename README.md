# codemode-mcp-gateway

**Connect your MCP servers once. Discover and compose their tools with JavaScript.**

codemode-mcp-gateway exposes one MCP tool, `execute`, instead of adding every upstream
tool schema to your agent's tool catalog. Agents discover tools on demand, inspect
their schemas, and write JavaScript to combine calls and return relevant results.

Use it with MCP clients such as OpenCode, Claude Code, and Codex. The gateway
handles tool connections and execution—not models or agent loops.

**Status:** Working MVP, not a production-hardened sandbox. Build from source with
**Bun 1.4.3**.

## Quick start

### 1. Install

Requires **Bun 1.4.3**. Run from the repository root:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run install:gw
"$HOME/.local/bin/gw" --version
```

Add `~/.local/bin` to your `PATH` to use `gw` directly.

The standalone executable includes its runtime. Local upstream servers may still
require their own runtimes and dependencies. Builds target the current platform;
standalone verification currently covers macOS arm64.

### 2. Configure your MCP servers

Run the guided setup or add servers directly to `~/.config/codemode-mcp-gateway/config.json`:

```sh
gw init
```

Or add servers directly (or import what you already configured in OpenCode, Claude Code, or Codex):

```sh
# Remote server (auto-detects OAuth and offers to sign in)
gw add notion https://mcp.notion.com/mcp

# Local server with a private secret reference (keeps raw API keys out of dotfiles)
gw add github --secret GITHUB_PERSONAL_ACCESS_TOKEN=github_token -- npx -y @modelcontextprotocol/server-github

# Or import from OpenCode / Claude Code / Codex
gw import
```

`config.json` stays clean, secret-free JSON safe to keep in your dotfiles (symlinks are preserved).
Raw secrets and OAuth grants live separately in `~/.local/state/codemode-mcp-gateway/` with mode `0600`.
For example, your auditable `config.json` looks like:

```json
{
  "mcp": {
    "servers": {
      "notion": {
        "type": "remote",
        "url": "https://mcp.notion.com/mcp",
        "oauth": {}
      },
      "github": {
        "type": "local",
        "command": ["npx", "-y", "@modelcontextprotocol/server-github"],
        "environment": {
          "GITHUB_PERSONAL_ACCESS_TOKEN": "{secret:github_token}"
        }
      }
    }
  }
}
```

Inspect auth readiness and complete any missing sign-ins or local secrets on this machine:

```sh
gw auth
gw auth login --all
gw auth set github_token
gw doctor
```

### 3. Connect your agent

**Stdio (recommended default):** zero background process, zero gateway bearer token, and completely dotfile-safe.

Print the snippet to paste into your client dotfiles, or pass `--apply` to merge with confirmation:

```sh
gw connect opencode
gw connect claude
gw connect codex

# Or merge directly (prompts before writing; preserves symlinks):
gw connect opencode --apply
```

**Shared HTTP mode (optional):** if you want multiple clients to share one running gateway, prepare the HTTP token, start `gw serve`, and connect with `--transport http`:

```sh
gw init --transport http
gw serve
gw connect opencode --transport http
```

Retrieve your HTTP bearer token privately when needed with `gw auth token`. **Never commit real tokens or copy them into logs.**

For manual stdio configuration, use `"command": "/absolute/path/to/gw"` with
`"args": ["serve", "--transport", "stdio"]` (append `"--config", "/absolute/path/to/config.json"`
for a non-default configuration). Each client launch owns its gateway process,
upstream connections, and execution limits.

## Discover, inspect, call

Agents submit JavaScript to `execute({ code })`. Code runs as an async function
body, so top-level `await` and `return` work.

These examples use the math upstream from the [gateway examples](packages/gateway/examples/README.md).
Each snippet is a separate `execute` invocation—not a terminal command.

### Discover tools

```js
return await tools.searchTools({
  query: "add numbers",
  server: "math",
});
```

Search returns ranked name and description previews, pagination information, and
upstream availability. Full schemas are fetched separately.

### Inspect a schema

Use the exact qualified name returned by discovery:

```js
return await tools.describeTool({ name: "math.add" });
```

### Call the tool

After inspecting its schema:

```js
const response = await tools["math.add"]({ a: 2, b: 3 });

if (response.isError) {
  return response.content;
}

return response.structuredContent.sum;
```

The result is `5`.

Complete upstream MCP responses are available inside the script. Check `isError`
explicitly: an upstream tool error is returned data, not automatically a thrown
JavaScript exception.

### Compose calls

Use ordinary JavaScript to combine independent requests and select the result you
need:

```js
const responses = await Promise.all([
  tools["math.add"]({ a: 2, b: 3 }),
  tools["math.add"]({ a: 10, b: 20 }),
]);

return responses.map((response) => {
  if (response.isError) {
    return { error: response.content };
  }

  return { sum: response.structuredContent.sum };
});
```

## CLI examples

```sh
# Guided setup & server management (symlink-safe JSON dotfiles)
gw init
gw add notion https://mcp.notion.com/mcp
gw list
gw remove notion
gw import

# Auth & private local secrets
gw auth
gw auth login --all
gw auth login notion --force
gw auth set github_token
gw auth token

# Connect AI clients (print by default; --apply merges safely)
gw connect opencode
gw connect claude --apply
gw connect codex --transport http

# Health, status, and live BM25 tool search
gw doctor
gw status
gw status --probe
gw tools --probe
gw tools search "create issue" --probe

# Get focused help
gw help
gw help auth login
```

`status` queries a running HTTP gateway when available and falls back to offline
config/auth status when no HTTP gateway is running; pass `--probe` to test live
connections transiently. `doctor` validates config, checks auth/secrets/env, and
probes upstreams in one command.

Use `--config /path/to/config.json` to select another configuration. `gw auth
login` and `gw auth set` notify a running HTTP gateway to reconnect after
credentials change; editing `config.json` still requires restarting the gateway.

See the [gateway guide](packages/gateway/README.md) for full configuration and
command details.

## How it works

```text
MCP client
    │
    │ execute({ code })
    ▼
Gateway
    ├── Fresh worker + QuickJS VM
    │       │
    │       └── Tool calls over a JSON bridge
    │                   │
    └── Host adapters ──┴── Upstream MCP servers
    │
    ▼
Returned value or error text
```

Each execution runs in a fresh QuickJS VM with resource limits. Scripts have no
direct access to host filesystem, network, or process APIs. External actions go
through configured host tools.

The host owns upstream connections and credentials. Each execution receives a
snapshot of available tool bindings; an HTTP gateway shares its executor and
upstream connections across client sessions.

### Results and large output

Agent-facing responses contain text: strings are returned directly, and other
values are serialized as JSON.

Above **40,000 UTF-8 bytes**, the gateway returns a preview and a private local path
to the full output. Clients can read that file with their own file or shell tools
when they share the gateway's filesystem. Files are temporary and tied to the MCP
session.

See the [execution reference](docs/reference.md) for output and lifecycle details.

### Execution boundaries

- Tools retain the permissions of their upstream connections.
- Cancellation cannot undo upstream side effects.
- Failed scripts are not automatically replayed.
- Guest memory and execution limits do not cap all host work or upstream payload
  allocations.
- HTTP serving is authenticated and loopback-only.
- Upstream OAuth credentials and local `{secret:NAME}` values are stored locally as
  plaintext files with owner-only permissions (`~/.local/state/codemode-mcp-gateway/credentials/`
  and `~/.local/state/codemode-mcp-gateway/secrets/`, mode `0600`).

Default gateway limits include 30-second guest and 60-second total execution
deadlines, four concurrent executions, 100 tool calls per execution, ten active
calls per execution, and a 256 MiB guest memory limit.

See [limits and boundaries](packages/codemode/README.md#limits-and-boundaries) and
[local deployment](docs/local-installation.md) for the complete contracts.

## Packages

| Package                                                         | Purpose                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@codemode-mcp-gateway/codemode`](packages/codemode/README.md) | Execute JavaScript with host tools, without an MCP dependency        |
| [`@codemode-mcp-gateway/mcp`](packages/mcp/README.md)           | MCP adapters, catalogs, generic BM25 search and schema discovery     |
| [`codemode-mcp-gateway`](packages/gateway/README.md)            | Upstream connections, catalog composition, configuration, OAuth, CLI |

All three currently support Bun only. Package names are provisional and unpublished.

## Development

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
bun run example
```

`bun run check` runs builds, typechecking, lint, formatting checks, tests, and
packaged-consumer verification.

Oxlint loads the locally vendored [anti-slop rules](lint-rules/UPSTREAM.md)
alongside the existing native and Stylistic rules. The installation record documents
the pinned source, boundary-policy exceptions, and outstanding migration findings.

See [architecture and ownership](docs/architecture.md),
[testing conventions](docs/testing.md), the [script guide](scripts/README.md),
and [project conventions](AGENTS.md).

## Documentation

- [Documentation index](docs/README.md)
- [Local installation and client setup](docs/local-installation.md)
- [Gateway configuration and CLI](packages/gateway/README.md)
- [Runnable examples](examples/README.md)
- [Execution and MCP reference](docs/reference.md)

## License

[MIT](LICENSE). Third-party components retain their respective licenses and notices.
