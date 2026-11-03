/** Fingerprint the current ranking implementation, separately from frozen comparison artifacts. */
export async function currentSearchSource() {
  const files = await Promise.all(
    ["index.ts", "catalog.ts", "search.ts", "bm25.ts", "types.ts"].map(async (name) => {
      const path = `packages/mcp/src/${name}`;
      const text = await Bun.file(new URL(`../../${path}`, import.meta.url)).text();

      return { path, sha256: digest(text) };
    }),
  );

  return {
    package: "@codemode-mcp-gateway/mcp",
    files,
    sha256: digest(files.map((file) => `${file.path}\0${file.sha256}\n`).join("")),
  };
}

function digest(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
