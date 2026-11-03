import { strictEqual, ok } from "node:assert";
import { basename } from "node:path";
import { z } from "zod";

strictEqual(
  process.argv.length,
  3,
  "Usage: bun run scripts/search-comparison-snapshot.ts <verified-pre-scheduling-bundle>",
);

const bundlePath = process.argv[2];

ok(bundlePath);

const destination = new URL("./fixtures/search-comparison/", import.meta.url);
const sourceRevision = "12c1c1a1e16ace00105e2e0c724dd948c95fa7287a19becce229141e4d93343e";
const gitRevision = "194cc86e3ae6400958555bd4116849d822d69263";
const githubRevision = "f2a07cd13243ea9773a0ef42692e5b0e156f0951";
const gitBase = `https://raw.githubusercontent.com/modelcontextprotocol/servers/${gitRevision}/`;
const githubBase = `https://raw.githubusercontent.com/github/github-mcp-server/${githubRevision}/`;

const toolSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    inputSchema: z.record(z.string(), z.unknown()),
  })
  .passthrough();

// Acquisition only reads JSON/text. It never imports or starts upstream server code.
const gitPath = "src/git/tests/snapshots/list_tools.json";
const gitText = await get(gitBase + gitPath);
const gitTools = z.object({ tools: z.array(toolSchema) }).parse(JSON.parse(gitText)).tools;

const tree = z
  .object({ truncated: z.literal(false), tree: z.array(z.object({ path: z.string() })) })
  .parse(
    JSON.parse(
      await get(
        `https://api.github.com/repos/github/github-mcp-server/git/trees/${githubRevision}?recursive=1`,
      ),
    ),
  );

const paths = tree.tree
  .flatMap(({ path }) =>
    path.startsWith("pkg/github/__toolsnaps__/") && path.endsWith(".snap") ? [path] : [],
  )
  .sort();

const snapshots: { path: string; sha256: string; tool: z.infer<typeof toolSchema> }[] = [];
const omitted: string[] = [];

for (let start = 0; start < paths.length; start += 8) {
  const batch = await Promise.all(
    paths.slice(start, start + 8).map(async (path) => {
      const text = await get(githubBase + path);
      const parsed = toolSchema.safeParse(JSON.parse(text));

      if (!parsed.success || basename(path, ".snap") !== parsed.data.name)
        return { kind: "omitted", path } as const;

      return { kind: "tool", path, sha256: digest(text), tool: parsed.data } as const;
    }),
  );

  for (const entry of batch) {
    if (entry.kind === "tool") snapshots.push(entry);
    else omitted.push(entry.path);
  }
}

strictEqual(new Set(snapshots.map(({ tool }) => tool.name)).size, snapshots.length);

const bundle = await Bun.file(bundlePath).text();

// This digest identifies the already captured artifact, not a rebuilt/tuned ranker.
const bundleSha256 = digest(bundle);

strictEqual(
  bundleSha256,
  "6867328f48f2d540142d58b53d37e79e2f7c8f738d49e19e2296c300488a6f76",
  "Use the verified pre-scheduling artifact, not a newly rebuilt ranker.",
);

const licenses = {
  reference: await get(gitBase + "LICENSE"),
  github: await get(githubBase + "LICENSE"),
  pi: await get(
    "https://raw.githubusercontent.com/earendil-works/pi/c9f4c7b9fcd0f3e6b5bbc35c7c9b6cda35580eb8/LICENSE",
  ),
  opencode: await get(
    "https://raw.githubusercontent.com/anomalyco/opencode/0b211e7d994d370288cb59b551dbd2c61596dbec/LICENSE",
  ),
};

const manifest = {
  version: 1,
  gateway: {
    sourceSha256: sourceRevision,
    bundleSha256,
    artifact: "gateway-baseline.txt",
    note: "Pre-scheduling bundle captured before edits; seven-file source fingerprint verified against completed reports.",
  },
  catalogs: [
    {
      id: "git",
      split: "development",
      repository: "modelcontextprotocol/servers",
      revision: gitRevision,
      license: "See LICENSE-reference.txt (upstream Apache-2.0/MIT transition notice)",
      files: [{ path: gitPath, sha256: digest(gitText) }],
      tools: gitTools,
    },
    {
      id: "github",
      split: "heldout",
      repository: "github/github-mcp-server",
      revision: githubRevision,
      license: "MIT",
      files: snapshots.map(({ path, sha256 }) => ({ path, sha256 })),
      tools: snapshots.map(({ tool }) => tool),
      omittedSnapshots: omitted,
    },
  ],
};

await Bun.write(new URL("catalogs.json", destination), JSON.stringify(manifest, null, 2) + "\n");

await Bun.write(new URL("gateway-baseline.txt", destination), bundle);

await Bun.write(new URL("LICENSE-reference.txt", destination), licenses.reference);

await Bun.write(new URL("LICENSE-github.txt", destination), licenses.github);

await Bun.write(new URL("LICENSE-pi.txt", destination), licenses.pi);

await Bun.write(new URL("LICENSE-opencode.txt", destination), licenses.opencode);

console.log(
  JSON.stringify({
    bundleSha256,
    catalogs: manifest.catalogs.map((catalog) => ({ id: catalog.id, tools: catalog.tools.length })),
    omittedSnapshots: omitted.length,
  }),
);

async function get(url: string): Promise<string> {
  const response = await fetch(url);
  ok(response.ok, `Snapshot download failed: ${response.status} ${url}`);

  return response.text();
}

function digest(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
