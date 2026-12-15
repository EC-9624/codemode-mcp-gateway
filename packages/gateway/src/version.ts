declare const GW_BUILD_VERSION: string;

let cached: Promise<string> | undefined;

/** Standalone builds embed this value; source and packed runs read their own manifest. */
export function gatewayVersion(): Promise<string> {
  if (typeof GW_BUILD_VERSION !== "undefined") return Promise.resolve(GW_BUILD_VERSION);

  cached ??= readPackageVersion().catch((cause: unknown) => {
    cached = undefined;
    throw cause;
  });

  return cached;
}

async function readPackageVersion(): Promise<string> {
  const manifest: unknown = await Bun.file(new URL("../package.json", import.meta.url)).json();
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("version" in manifest) ||
    typeof manifest.version !== "string"
  )
    throw new Error("Invalid gateway package manifest version.");

  return manifest.version;
}
