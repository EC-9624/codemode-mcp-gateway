/**
 * Process lifetime of the stdio gateway. Gateway owns connections and MCP instances.
 *
 * Discovery/status is available while upstreams initialize independently. EOF cancels setup.
 * Gateway events use terminal text or structured JSON on stderr;
 * agents receive public protocol messages but only `Host tool failed.` for unknown exceptions.
 *
 * EOF, SIGINT, and SIGTERM abort setup and active executions. Cleanup closes the MCP
 * servers before releasing upstream resources, including on partial startup. Stdio
 * waits for the child's actual close; HTTP requests session deletion before closing.
 */
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { runService, type ServiceOptions } from "../service.ts";

/**
 * Load configuration and serve MCP on process stdin/stdout until EOF or a shutdown signal.
 * Installs SIGINT/SIGTERM listeners for this call and removes them during cleanup.
 * An optional host signal also cancels startup and serving; its reason stays private.
 * Resolves after shutdown cleanup; uncancelled startup and cleanup failures reject.
 */
export async function serve(path: string, options: ServiceOptions = {}): Promise<void> {
  await runService(path, "stdio", options, {
    start: async ({ gateway, logger, stop }) => {
      const wire = new StdioServerTransport();

      const entry = serveStdio(
        () => gateway.createServer({ transport: "stdio", closeReason: () => "transport" }),
        {
          transport: wire,
          onerror: () =>
            logger.emit({
              name: "gw.service.failed",
              attributes: { "gw.component": "stdio", "error.type": "mcp_protocol" },
            }),
        },
      );

      // Preserve the SDK's close callback while observing EOF even before handshake.
      const onClose = wire.onclose;
      wire.onclose = () => {
        onClose?.();
        stop("eof");
      };

      return { close: () => entry.close() };
    },
  });
}
