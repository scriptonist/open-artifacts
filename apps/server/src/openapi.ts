export function buildOpenApiSpec(baseUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Open Artifacts Registry API",
      version: "0.1.0",
      description:
        "Cloud-agnostic, self-hostable artifact registry API for coding agents and small teams."
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        bearerApiKey: {
          type: "http",
          scheme: "bearer",
          description: "Scoped API key (oa_live_...)"
        },
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "oa_session"
        }
      }
    },
    paths: {
      "/healthz": { get: { summary: "Liveness probe", responses: { "200": { description: "OK" } } } },
      "/readyz": { get: { summary: "Readiness probe (DB + ArtifactStore)", responses: { "200": { description: "Ready" } } } },
      "/api/v1/auth/login": { post: { summary: "Local owner login", responses: { "200": { description: "Session set" } } } },
      "/api/v1/auth/oidc/start": { get: { summary: "Initiate OIDC PKCE login", responses: { "302": { description: "Redirect to IdP" } } } },
      "/api/v1/auth/oidc/callback": { get: { summary: "Complete OIDC login", responses: { "302": { description: "Redirect to dashboard" } } } },
      "/api/v1/api-keys": {
        get: { summary: "List API keys", security: [{ sessionCookie: [] }], responses: { "200": { description: "List of keys" } } },
        post: { summary: "Mint scoped API key", security: [{ sessionCookie: [] }], responses: { "201": { description: "Plaintext key returned once" } } }
      },
      "/api/v1/artifacts": {
        get: { summary: "List/search artifacts", responses: { "200": { description: "Artifact list" } } },
        post: {
          summary: "Publish new artifact (v1)",
          security: [{ bearerApiKey: [] }, { sessionCookie: [] }],
          responses: { "201": { description: "Created artifact, version, and share URL" } }
        }
      },
      "/api/v1/artifacts/{idOrSlug}": {
        get: { summary: "Get artifact metadata, versions, and preview URL", responses: { "200": { description: "Artifact detail" } } },
        patch: { summary: "Update artifact metadata or visibility", security: [{ bearerApiKey: [] }, { sessionCookie: [] }], responses: { "200": { description: "Updated artifact" } } },
        delete: { summary: "Delete artifact", security: [{ bearerApiKey: [] }, { sessionCookie: [] }], responses: { "204": { description: "Deleted" } } }
      },
      "/api/v1/artifacts/{idOrSlug}/versions": {
        post: { summary: "Publish next immutable version (v2, v3, ...)", security: [{ bearerApiKey: [] }, { sessionCookie: [] }], responses: { "201": { description: "Version published" } } }
      },
      "/api/v1/artifacts/{idOrSlug}/versions/{version}/files": {
        get: { summary: "Inspect source files for a version", responses: { "200": { description: "Source file list" } } }
      },
      "/api/v1/artifacts/{idOrSlug}/versions/{version}/download": {
        get: { summary: "Download version bundle as ZIP", responses: { "200": { description: "application/zip" } } }
      },
      "/api/v1/artifacts/{idOrSlug}/shares": {
        get: { summary: "List share links for artifact", security: [{ bearerApiKey: [] }, { sessionCookie: [] }], responses: { "200": { description: "Share list" } } },
        post: { summary: "Create share link (optional passcode, expiry, version pin)", security: [{ bearerApiKey: [] }, { sessionCookie: [] }], responses: { "201": { description: "Created share link" } } }
      },
      "/api/v1/artifacts/{idOrSlug}/shares/{shareId}": {
        delete: { summary: "Revoke share link immediately", security: [{ bearerApiKey: [] }, { sessionCookie: [] }], responses: { "204": { description: "Revoked" } } }
      },
      "/api/v1/shares/{token}/unlock": {
        post: { summary: "Unlock passcode-protected share link", responses: { "200": { description: "Scoped unlock cookie set" } } }
      },
      "/api/v1/shares/{token}/resolve": {
        get: { summary: "Resolve share link metadata and signed preview URL", responses: { "200": { description: "Resolved share" } } }
      },
      "/preview/{signedToken}/{path}": {
        get: { summary: "Sandboxed artifact preview gateway", responses: { "200": { description: "Immutable asset with strict CSP" } } }
      }
    }
  };
}
