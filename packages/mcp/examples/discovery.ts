import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { CodeExecutor } from "@codemode-mcp-gateway/codemode";
import { createMcpCatalog, createDiscoveryTools } from "@codemode-mcp-gateway/mcp";

// Supply any stdio MCP server command; no server-specific tool names or schemas are configured here.
const [command, ...args] = process.argv.slice(2);

if (command === undefined)
  throw new Error(
    "Usage: bun --conditions=development run examples/discovery.ts <mcp-command> [args...]",
  );

await using cleanup = new AsyncDisposableStack();
const client = new Client({ name: "bm25-discovery-example", version: "1" });

cleanup.defer(() => client.close());

await client.connect(new StdioClientTransport({ command, args }));

const catalog = await createMcpCatalog(client);
const executor = new CodeExecutor({ tools: createDiscoveryTools(catalog) });

// Discovery only: target callbacks are deliberately not bound in this example's executor.
console.log(await executor.execute('return await tools.searchTools({ query: "search" });'));
