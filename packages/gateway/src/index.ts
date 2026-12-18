/** Programmatic gateway composition; importing this entry does not start the CLI. */
export {
  Configuration,
  ServerConfiguration,
  ServerName,
  configurationPath,
  referencedTemplates,
  resolveEnvironment,
  resolveHeaders,
  resolveTemplate,
  writeConfiguration,
  readEditableConfiguration,
  type ConfigurationInput,
  type EditableConfiguration,
  type EditableServerConfiguration,
  type TemplateReferences,
} from "./config.ts";
export { Gateway, type GatewayOptions } from "./gateway.ts";
export { type ServerStatus } from "./server-status.ts";
export { type ToolList } from "./tool-list.ts";
export { serve } from "./stdio/serve.ts";
export { GatewayHttpServer, type HttpOptions, type HttpListenResult } from "./http/server.ts";
export { login, logout, type LoginOptions } from "./auth/login.ts";
export {
  inspectAuth,
  probeRemoteOAuth,
  type OAuthAuthState,
  type RemoteAuthProbe,
  type ServerAuthStatus,
  type TemplateCheck,
} from "./auth/status.ts";
export {
  type CredentialOptions,
  type CredentialStore,
  Credentials,
  type OAuthConnection,
} from "./auth/credentials.ts";
export { fileCredentialStore } from "./auth/file-store.ts";
export {
  SecretName,
  SecretResult,
  fileSecretStore,
  type SecretFailure,
  type SecretStore,
} from "./auth/secrets.ts";
export { AuthorizationError, type AuthResult, type AuthFailure } from "./auth/result.ts";
export { Logger, type LoggerOptions } from "./observability/logger.ts";
export type { GatewayEvent, GatewayLog } from "./observability/events.ts";
export {
  clientConfigPath,
  clientNames,
  isClientName,
  readClientServers,
  extractImportedSecrets,
  renderClientConfig,
  applyClientConfig,
  type ClientLocationOptions,
  type ClientName,
  type ClientSnippet,
  type ConnectOptions,
  type ExtractedSecret,
  type ImportedServer,
} from "./clients/clients.ts";
