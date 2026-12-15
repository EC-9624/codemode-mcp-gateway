import { GatewayHttpServer } from "./server.ts";
import { httpToken } from "./token.ts";
import { GatewayError } from "../errors.ts";
import { runService, type ServiceOptions } from "../service.ts";

/** Foreground HTTP process; deployment and client configuration belong to the caller. */
export async function serveHttp(path: string, options: ServiceOptions = {}): Promise<void> {
  let bearerToken = "";

  await runService(path, "http", options, {
    prepare: async () => {
      bearerToken = await httpToken();
    },
    start: async ({ config, gateway, fail }) => {
      // Bind before connecting upstreams: an occupied port must not create a second
      // gateway's connections. Upstreams may remain needs-auth without blocking MCP.
      const opened = await GatewayHttpServer.listen(gateway, {
        port: config.service.port,
        bearerToken,
      });

      if (!opened.ok) {
        fail("http", opened.error.kind);
        throw new GatewayError(opened.error.message);
      }

      return {
        port: Number(opened.server.url.port),
        failure: opened.server.failure,
        close: () => opened.server.close(),
      };
    },
  });
}
