import { appendFileSync } from "node:fs";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import {
  createNativeServer,
  loadNativeCatalog,
  NativeDiscovery,
} from "../support/native-discovery.ts";

const options = z
  .object({
    algorithm: z.enum(["gateway-frozen", "opencode-style", "pi-style"]),
    track: z.enum(["text", "enriched"]),
    corpus: z.enum(["fresh", "mixed"]),
    maxCalls: z.number().int().min(1).max(12),
    audit: z.string().min(1),
  })
  .parse(JSON.parse(process.argv[2] ?? "null"));

const catalog = await loadNativeCatalog(options.corpus);

appendFileSync(
  options.audit,
  JSON.stringify({
    phase: "started",
    algorithm: options.algorithm,
    track: options.track,
    corpus: options.corpus,
    maxCalls: options.maxCalls,
    hashes: catalog.hashes,
    targetExecutionAvailable: false,
  }) + "\n",
  { mode: 0o600 },
);

// A new process/connection owns one state. The runner must never reuse this fixture for another trial.
serveStdio(() => {
  const state = new NativeDiscovery(catalog, options.algorithm, options.track, options.maxCalls);

  return createNativeServer(state, catalog.namespaces, (event) => {
    try {
      appendFileSync(options.audit, JSON.stringify(event) + "\n", { mode: 0o600 });
    } catch (cause) {
      throw new Error("Native discovery audit write failed.", { cause });
    }
  });
});
