import { randomBytes } from "node:crypto";
import {
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  registerClient,
  startAuthorization,
  exchangeAuthorization,
  validateAuthorizationResponseIssuer,
  OAuthError,
  OAuthErrorCode,
  type AuthorizationServerMetadata,
  type FetchLike,
} from "@modelcontextprotocol/client";
import {
  withTokens,
  Credentials,
  type CredentialStore,
  type OAuthConnection,
} from "./credentials.ts";
import { listenForCallback } from "./loopback.ts";
import { AuthResult, AuthorizationError } from "./result.ts";
import { oauthDeadline, oauthEndpoint } from "./network.ts";
import { fileSecretStore, loadNamedSecrets, type SecretStore } from "./secrets.ts";
import { resolveTemplate } from "../config.ts";

export type OAuthDiscovery = {
  issuer: string;
  authorizationServerUrl: string;
  metadata: AuthorizationServerMetadata;
  resource: string | null;
  resourceScopes: string[] | undefined;
  challengeScope: string | undefined;
};

export type AuthorizeOptions = {
  force?: boolean;
  secrets?: SecretStore;
};

/** Prepare one browser authorization attempt. The caller owns it and saves its completed grant. */
export async function authorize(
  connection: OAuthConnection,
  store: CredentialStore,
  signal: AbortSignal,
  options: AuthorizeOptions = {},
) {
  const stored = await store.load();
  if (!stored.ok) return stored;

  let staticClient: { client_id: string; client_secret?: string } | undefined;

  if (connection.clientId !== undefined) {
    staticClient = { client_id: connection.clientId };

    if (connection.clientSecret !== undefined) {
      const secretNames = [
        ...connection.clientSecret.matchAll(/\{secret:([A-Za-z_][A-Za-z0-9_-]*)\}/g),
      ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

      let secretValues: Readonly<Record<string, string | undefined>> = {};

      if (secretNames.length > 0) {
        const loaded = await loadNamedSecrets(options.secrets ?? fileSecretStore(), secretNames);
        if (!loaded.ok)
          return AuthResult.failure("storage", loaded.error.message, loaded.error.cause);

        secretValues = loaded.value;
      }

      const resolved = resolveTemplate(
        connection.clientSecret,
        `OAuth clientSecret for ${JSON.stringify(connection.id)}`,
        process.env,
        secretValues,
      );

      if (!resolved.ok) return AuthResult.failure("invalid", resolved.message);

      staticClient.client_secret = resolved.value;
    }
  }

  const discovered = await discoverOAuth(connection, signal);
  if (!discovered.ok) return discovered;

  const discovery = discovered.value;
  const previous = stored.value;

  // Explicit configuration wins over challenge scopes, then resource-advertised scopes.
  // Do not request every scope supported by the authorization server.
  const scopes = new Set(
    (connection.scope ?? discovery.challengeScope)?.split(/\s+/).filter(Boolean) ??
      discovery.resourceScopes ??
      [],
  );

  // Some providers require offline_access to issue refresh tokens. Either discovery
  // source may advertise it; requesting it does not guarantee a refresh token.
  if (
    discovery.resourceScopes?.includes("offline_access") ||
    discovery.metadata.scopes_supported?.includes("offline_access")
  )
    scopes.add("offline_access");

  // DCR defaults can differ from resource scopes. Register and request the same grant
  // so consent cannot be constrained by an incompatibly scoped client registration.
  const scope = scopes.size === 0 ? undefined : [...scopes].join(" ");

  // DCR expiry is Unix seconds; 0 means no expiry, and omission supplies no deadline.
  const expiresAt = previous?.client.client_secret_expires_at;

  const reusable =
    !options.force &&
    staticClient === undefined &&
    previous !== undefined &&
    previous.upstreamUrl === connection.url &&
    previous.issuer === discovery.issuer &&
    previous.resource === discovery.resource &&
    (expiresAt === undefined || expiresAt === 0 || expiresAt * 1000 > Date.now());

  if (signal.aborted) return AuthResult.failure("cancelled", "OAuth login was cancelled.");

  await using setup = new AsyncDisposableStack();

  const port = callbackPort(reusable ? previous.redirectUri : undefined);
  if (!port.ok) return port;

  const state = randomBytes(32).toString("base64url");
  const callback = await listenForCallback(state, signal, port.value);

  if (!callback.ok) return callback;

  const listener = setup.use(callback.value);
  let client = staticClient ?? (reusable ? previous.client : undefined);
  if (client === undefined) {
    if (discovery.metadata.registration_endpoint === undefined) {
      return AuthResult.failure(
        "unsupported",
        "This OAuth server does not support dynamic registration. Configure oauth.clientId (and optional oauth.clientSecret) in config.json.",
      );
    }

    try {
      // Intentionally retain deprecated DCR: initial login has no CIMD yet.
      // Pre-registered oauth.clientId/clientSecret is supported above when DCR is unavailable.
      // https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2858
      client = await registerClient(discovery.authorizationServerUrl, {
        metadata: discovery.metadata,
        clientMetadata: {
          client_name: "codemode-mcp-gateway",
          application_type: "native",
          redirect_uris: [listener.redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        ...(scope === undefined ? {} : { scope }),
        fetchFn: authFetch(signal, connection.url),
      });
    } catch (cause) {
      return oauthFailure(cause, signal);
    }
  }

  const parsed = Credentials.safeParse({
    version: 1,
    upstreamUrl: connection.url,
    issuer: discovery.issuer,
    resource: discovery.resource,
    redirectUri: listener.redirectUri,
    client,
    authorization: { status: "required" },
  } satisfies Credentials);

  if (!parsed.success) {
    return AuthResult.failure(
      "invalid",
      "The upstream returned unsupported or invalid OAuth client registration.",
    );
  }

  const record = parsed.data;

  // Keep new registration even if consent is denied; the next login can reuse its redirect URI.
  if (!reusable) {
    const saved = await store.save(record);
    if (!saved.ok) return saved;
  }

  let authorization;
  try {
    authorization = await startAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.metadata,
      clientInformation: record.client,
      redirectUrl: listener.redirectUri,
      state,
      ...(scope === undefined ? {} : { scope }),
      ...(discovery.resource === null ? {} : { resource: discovery.resource }),
    });
  } catch (cause) {
    return oauthFailure(cause, signal);
  }

  const verifier = authorization.codeVerifier;
  let completed: Promise<AuthResult<Credentials>> | undefined;
  const cleanup = setup.move();

  return AuthResult.success({
    url: authorization.authorizationUrl,
    /** Snapshot expected at commit; a concurrent logout/login/refresh must not be overwritten. */
    previous: reusable ? previous : record,
    // A code exchange must not be repeated, including after an uncertain failure.
    complete: () =>
      (completed ??= listener.response.then((response) =>
        response.ok
          ? exchangeCallback(record, discovery, verifier, response.value, signal)
          : response,
      )),
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  });
}

async function exchangeCallback(
  record: Credentials,
  discovery: OAuthDiscovery,
  verifier: string,
  callback: URL,
  signal: AbortSignal,
): Promise<AuthResult<Credentials>> {
  if (`${callback.origin}${callback.pathname}` !== record.redirectUri || callback.hash !== "") {
    return AuthResult.failure(
      "invalid",
      "The OAuth callback did not match the registered redirect URI.",
    );
  }

  const parameters = callback.searchParams;
  if ([...parameters.keys()].some((name) => parameters.getAll(name).length !== 1)) {
    return AuthResult.failure("invalid", "The OAuth callback contained duplicate parameters.");
  }

  const code = parameters.get("code");
  const error = parameters.get("error");
  if ((code !== null && error !== null) || code === "" || error === "") {
    return AuthResult.failure(
      "invalid",
      "The OAuth callback must contain one nonempty code or error.",
    );
  }

  const issuer = parameters.get("iss");
  try {
    validateAuthorizationResponseIssuer({
      iss: issuer ?? undefined,
      expectedIssuer: discovery.issuer,
      issParameterSupported:
        discovery.metadata.authorization_response_iss_parameter_supported === true,
    });
  } catch (cause) {
    return AuthResult.failure(
      "invalid",
      "The OAuth callback issuer did not match the authorization server.",
      cause,
    );
  }

  if (error !== null) {
    return AuthResult.failure(
      "denied",
      "OAuth authorization was denied. No tokens were exchanged.",
    );
  }

  if (code === null)
    return AuthResult.failure(
      "invalid",
      "The OAuth callback did not contain an authorization code.",
    );

  let tokens;
  try {
    tokens = await exchangeAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.metadata,
      clientInformation: record.client,
      authorizationCode: code,
      ...(issuer === null ? {} : { iss: issuer }),
      codeVerifier: verifier,
      redirectUri: record.redirectUri,
      ...(discovery.resource === null ? {} : { resource: discovery.resource }),
      fetchFn: authFetch(signal, record.upstreamUrl),
    });
  } catch (cause) {
    return oauthFailure(cause, signal);
  }

  return withTokens(record, tokens);
}

function callbackPort(redirectUri: string | undefined): AuthResult<number> {
  if (redirectUri === undefined) return AuthResult.success(0);

  const redirect = URL.parse(redirectUri);
  if (
    redirect === null ||
    redirect.protocol !== "http:" ||
    redirect.hostname !== "127.0.0.1" ||
    redirect.pathname !== "/oauth/callback" ||
    redirect.search !== "" ||
    redirect.hash !== "" ||
    redirect.username !== "" ||
    redirect.password !== "" ||
    Number(redirect.port) < 1024
  ) {
    return AuthResult.failure(
      "invalid",
      "Stored OAuth callback URI is not a supported loopback callback.",
    );
  }

  return AuthResult.success(Number(redirect.port));
}

export async function discoverOAuth(
  connection: OAuthConnection,
  signal: AbortSignal,
): Promise<AuthResult<OAuthDiscovery>> {
  let discoveryFailure: AuthResult<never> | undefined;
  let challengeScope: string | undefined;
  let info;
  try {
    const request = authFetch(signal, connection.url);

    const fetchFn: FetchLike = async (url, init) => {
      let response: Response;
      try {
        response = await request(url, init);
      } catch (cause) {
        discoveryFailure = oauthFailure(cause, signal);
        throw cause;
      }

      if (response.status === 429 || response.status >= 500)
        discoveryFailure = AuthResult.failure(
          "unavailable",
          "OAuth discovery is temporarily unavailable.",
        );

      return response;
    };

    const response = await fetchFn(connection.url, { headers: { Accept: "text/event-stream" } });
    // A successful probe may open an SSE stream; discovery only needs the headers.
    await response.body?.cancel();

    if (discoveryFailure !== undefined) return discoveryFailure;

    const challenge = response.status === 401 ? extractWWWAuthenticateParams(response) : {};
    const resourceMetadataUrl = challenge.resourceMetadataUrl;
    challengeScope = challenge.scope;

    if (resourceMetadataUrl !== undefined) {
      const permitted = await oauthEndpoint(
        resourceMetadataUrl,
        connection.url,
        oauthDeadline(signal),
      );

      if (!permitted.ok) return permitted;
    }

    info = await discoverOAuthServerInfo(connection.url, {
      fetchFn,
      ...(resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl }),
    });
  } catch (cause) {
    return oauthFailure(cause, signal);
  }

  // The SDK can fall back after failed resource discovery. An outage must not
  // masquerade as a changed resource binding or missing authorization metadata.
  if (discoveryFailure !== undefined) return discoveryFailure;

  const metadata = info.authorizationServerMetadata;
  if (metadata === undefined) {
    return AuthResult.failure(
      "invalid",
      "The upstream did not provide valid OAuth authorization-server metadata.",
    );
  }

  const seen = new Set<string>();
  const endpoints: string[] = [];
  for (const endpoint of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
  ]) {
    if (endpoint === undefined) continue;

    // Endpoints sharing a clean origin exercise identical scheme/DNS/SSRF rules.
    const url = URL.parse(endpoint);

    const key =
      url !== null && url.username === "" && url.password === "" && url.hash === ""
        ? url.origin
        : endpoint;

    if (seen.has(key)) continue;

    seen.add(key);
    endpoints.push(endpoint);
  }

  const deadline = oauthDeadline(signal);

  const checks = await Promise.all(
    endpoints.map((endpoint) => oauthEndpoint(endpoint, connection.url, deadline)),
  );

  for (const check of checks) if (!check.ok) return check;

  const resource = info.resourceMetadata?.resource ?? null;
  if (resource !== null) {
    const server = new URL(connection.url);
    const target = new URL(resource);
    // Match path segments, not just string prefixes: /api must not also match /apix.
    const prefix = target.pathname.endsWith("/") ? target.pathname : target.pathname + "/";
    if (
      target.origin !== server.origin ||
      target.hash !== "" ||
      target.username !== "" ||
      target.password !== "" ||
      (target.pathname !== server.pathname && !server.pathname.startsWith(prefix))
    ) {
      return AuthResult.failure(
        "invalid",
        "OAuth resource metadata does not match the configured upstream.",
      );
    }
  }

  return AuthResult.success({
    issuer: metadata.issuer,
    authorizationServerUrl: info.authorizationServerUrl,
    metadata,
    resource,
    resourceScopes: info.resourceMetadata?.scopes_supported,
    challengeScope,
  });
}

/** OAuth requests have no resource-server headers and cannot redirect credentials. */
export function authFetch(signal: AbortSignal, upstream: string): FetchLike {
  return async (input, init) => {
    const deadline = oauthDeadline(signal, init?.signal ?? undefined);
    const destination = await oauthEndpoint(input, upstream, deadline);
    if (!destination.ok) throw new AuthorizationError(destination.error);

    const headers = new Headers(init?.headers);
    headers.set("host", destination.value.host);

    // Connect to the checked address, but retain the original HTTP authority and TLS
    // identity. A second hostname lookup here would reopen the DNS-rebinding window.
    return fetch(destination.value.url, {
      ...init,
      headers,
      signal: deadline.signal,
      redirect: "error",
      keepalive: false,
      tls: { serverName: destination.value.hostname, rejectUnauthorized: true },
    });
  };
}

export function oauthFailure(cause: unknown, signal: AbortSignal): AuthResult<never> {
  if (cause instanceof AuthorizationError) return { ok: false, error: cause.failure };

  if (signal.aborted) {
    return AuthResult.failure(
      "cancelled",
      signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
        ? "OAuth login timed out. Run gw auth login again."
        : "OAuth operation was cancelled.",
      cause,
    );
  }

  if (
    isInvalidClient(cause) ||
    (cause instanceof OAuthError && cause.code === OAuthErrorCode.InvalidGrant)
  ) {
    return AuthResult.failure(
      "required",
      "Upstream authorization is no longer valid. Run gw auth login with the same --config path.",
      cause,
    );
  }

  if (
    cause instanceof OAuthError &&
    (cause.code === OAuthErrorCode.AccessDenied || cause.code === OAuthErrorCode.InvalidScope)
  ) {
    return AuthResult.failure(
      "denied",
      "The upstream denied OAuth authorization or the requested scope.",
      cause,
    );
  }

  return AuthResult.failure(
    "unavailable",
    "The OAuth operation failed. Credentials and upstream error details were not displayed.",
    cause,
  );
}

export function isInvalidClient(cause: unknown): boolean {
  return (
    cause instanceof OAuthError &&
    (cause.code === OAuthErrorCode.InvalidClient ||
      cause.code === OAuthErrorCode.UnauthorizedClient)
  );
}
