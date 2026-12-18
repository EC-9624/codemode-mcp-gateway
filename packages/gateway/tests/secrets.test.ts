import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileSecretStore } from "codemode-mcp-gateway";

describe("fileSecretStore", () => {
  test("stores, reads, lists, and deletes secrets with owner-only permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmg-secrets-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));

    const directory = join(root, "secrets");
    const store = fileSecretStore({ directory });

    expect(await store.list()).toEqual({ ok: true, value: [] });
    expect(await store.get("github_token")).toEqual({ ok: true, value: undefined });

    expect(await store.set("github_token", "ghp_secret_123")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await store.set("api_key", "key-456")).toEqual({ ok: true, value: undefined });

    expect(await store.get("github_token")).toEqual({ ok: true, value: "ghp_secret_123" });
    expect(await store.list()).toEqual({ ok: true, value: ["api_key", "github_token"] });

    if (process.platform !== "win32") {
      const fileStat = await stat(join(directory, "github_token.secret"));
      expect(fileStat.mode & 0o777).toBe(0o600);
    }

    expect(await store.delete("github_token")).toEqual({ ok: true, value: true });
    expect(await store.delete("github_token")).toEqual({ ok: true, value: false });
    expect(await store.get("github_token")).toEqual({ ok: true, value: undefined });
    expect(await store.list()).toEqual({ ok: true, value: ["api_key"] });
  });

  test("rejects invalid secret names and multiline or empty values", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmg-secrets-invalid-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));

    const store = fileSecretStore({ directory: join(root, "secrets") });

    const badName = await store.set("../escape", "value");
    expect(badName.ok).toBe(false);

    const emptyValue = await store.set("valid_name", "");
    expect(emptyValue.ok).toBe(false);

    const multiline = await store.set("valid_name", "line1\nline2");
    expect(multiline.ok).toBe(false);
  });

  test("refuses symlinked or world-readable secret files", async () => {
    if (process.platform === "win32") return;

    const root = await mkdtemp(join(tmpdir(), "cmg-secrets-unsafe-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));

    const directory = join(root, "secrets");
    const store = fileSecretStore({ directory });
    await store.set("loose", "value");
    await chmod(join(directory, "loose.secret"), 0o644);

    const loose = await store.get("loose");
    expect(loose.ok).toBe(false);
    if (loose.ok) throw new Error("Expected unsafe secret failure.");

    expect(loose.error.kind).toBe("storage");

    const external = join(root, "external");
    await writeFile(external, "value\n", { mode: 0o600 });
    await symlink(external, join(directory, "linked.secret"));

    const linked = await store.get("linked");
    expect(linked.ok).toBe(false);
  });
});
