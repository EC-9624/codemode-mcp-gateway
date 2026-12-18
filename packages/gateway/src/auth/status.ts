import {
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
} from "@modelcontextprotocol/client";
import { referencedTemplates, type Configuration, type ServerConfiguration } from "../config.ts";
import { oauthConnection, type CredentialOptions } from "./credentials.ts";
import { fileCredentialStore } from "./file-store.ts";
import { fileSecretStore } from "./secrets.ts";

export type TemplateCheck = {
  readonly name: string;
  readonly present: boolean;
};

export type OAuthAuthState = {
  readonly status: "authorized" | "expired" | "needs-login" | "invalid";
  readonly hasRefreshToken: boolean;
  readonly expiresAt?: string;
  readonly message?: string;
};

export type ServerAuthStatus = {
  readonly server: string;
  readonly type: "local" | "remote";
  readonly disabled: boolean;
  readonly oauth?: OAuthAuthState;
  readonly env: readonly TemplateCheck[];
  readonly secrets: readonly TemplateCheck[];
  readonly ready: boolean;
  readonly nextAction?: string;
};

export type RemoteAuthProbe =
  | { readonly kind: "oauth"; readonly registrationSupported: boolean; readonly issuer: string }
  | { readonly kind: "open" }
  | { readonly kind: "header-auth" }
  | { readonly kind: "unreachable"; readonly message: string };

/** Inspect local OAuth, secret, and env readiness for every configured server without opening upstream connections. */
export async function inspectAuth(
  config: Configuration,
  options: CredentialOptions & { environment?: Readonly<Record<string, string | undefined>> } = {},
): Promise<ServerAuthStatus[]> {
  const environment = options.environment ?? process.env;
  const secrets = options.secrets ?? fileSecretStore();
  const entries = Object.entries(config.mcp.servers);

  return await Promise.all(
    entries.map(([name, server]) => inspectServer(name, server, environment, secrets, options)),
  );
}

/**
 * Probe a remote MCP URL to detect whether it requires OAuth and whether DCR is advertised.
 * Never throws on expected network or HTTP failures; returns an explicit discriminated union.
 */
export async function probeRemoteOAuth(
  url: string,
  signal?: AbortSignal,
): Promise<RemoteAuthProbe> {
  const timeout = AbortSignal.timeout(5_000);
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "codemode-mcp-gateway", version: "0.0.0" },
        },
      }),
      redirect: "error",
      signal: combined,
    });
  } catch (cause) {
    return {
      kind: "unreachable",
      message: cause instanceof Error ? cause.message : "Could not reach the remote MCP server.",
    };
  }

  // Drain/cancel the body immediately so the socket does not stay open.
  await response.body?.cancel().catch(() => {});

  if (response.status !== 401) return { kind: "open" };

  const challenge = extractWWWAuthenticateParams(response);

  try {
    const info = await discoverOAuthServerInfo(url, {
      ...(challenge.resourceMetadataUrl === undefined
        ? {}
        : { resourceMetadataUrl: challenge.resourceMetadataUrl }),
      fetchFn: (input, init) =>
        fetch(input, {
          ...init,
          redirect: "error",
          signal:
            init?.signal === undefined || init.signal === null
              ? combined
              : AbortSignal.any([combined, init.signal]),
        }),
    });

    if (info.authorizationServerMetadata === undefined) return { kind: "header-auth" };

    return {
      kind: "oauth",
      registrationSupported: info.authorizationServerMetadata.registration_endpoint !== undefined,
      issuer: info.authorizationServerMetadata.issuer,
    };
  } catch {
    return { kind: "header-auth" };
  }
}

async function inspectServer(
  name: string,
  server: ServerConfiguration,
  environment: Readonly<Record<string, string | undefined>>,
  secrets: ReturnType<typeof fileSecretStore>,
  options: CredentialOptions,
): Promise<ServerAuthStatus> {
  const refs = referencedTemplates(server);

  const env: TemplateCheck[] = refs.env.map((variable) => ({
    name: variable,
    present: Object.hasOwn(environment, variable) && environment[variable] !== undefined,
  }));

  const secretChecks: TemplateCheck[] = [];
  let secretError: string | undefined;

  for (const secretName of refs.secrets) {
    const loaded = await secrets.get(secretName);
    if (!loaded.ok) {
      secretChecks.push({ name: secretName, present: false });
      secretError ??= loaded.error.message;
      continue;
    }

    secretChecks.push({ name: secretName, present: loaded.value !== undefined });
  }

  let oauth: OAuthAuthState | undefined;
  const connection = oauthConnection(name, server);

  if (connection.ok) {
    const store = (options.store ?? fileCredentialStore)(connection.value);
    const loaded = await store.load();

    if (!loaded.ok) {
      oauth = { status: "invalid", hasRefreshToken: false, message: loaded.error.message };
    } else if (loaded.value === undefined || loaded.value.authorization.status !== "authorized") {
      oauth = { status: "needs-login", hasRefreshToken: false };
    } else {
      const auth = loaded.value.authorization;
      const hasRefreshToken = auth.tokens.refresh_token !== undefined;

      const expiresAtMs =
        auth.tokens.expires_in === undefined
          ? undefined
          : auth.receivedAt + auth.tokens.expires_in * 1000;

      const expired = expiresAtMs !== undefined && expiresAtMs <= Date.now();

      oauth = {
        status: expired ? "expired" : "authorized",
        hasRefreshToken,
        ...(expiresAtMs === undefined ? {} : { expiresAt: new Date(expiresAtMs).toISOString() }),
      };
    }
  }

  const missingSecret = secretChecks.find((check) => !check.present);
  const missingEnv = env.find((check) => !check.present);

  const oauthReady =
    oauth === undefined ||
    oauth.status === "authorized" ||
    (oauth.status === "expired" && oauth.hasRefreshToken);

  const ready = missingSecret === undefined && missingEnv === undefined && oauthReady;

  let nextAction: string | undefined;
  if (secretError !== undefined) {
    nextAction = secretError;
  } else if (missingSecret !== undefined) {
    nextAction = `gw auth set ${missingSecret.name}`;
  } else if (missingEnv !== undefined) {
    nextAction = `export ${missingEnv.name}=...`;
  } else if (oauth !== undefined && !oauthReady) {
    nextAction = `gw auth login ${name}`;
  }

  return {
    server: name,
    type: server.type,
    disabled: server.disabled,
    env,
    secrets: secretChecks,
    ready,
    ...(oauth === undefined ? {} : { oauth }),
    ...(nextAction === undefined ? {} : { nextAction }),
  };
}
