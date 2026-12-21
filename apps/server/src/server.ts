import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { Cause, Effect, Exit, ManagedRuntime, Schema } from "effect";
import { ArtifactService, AuthService, RegistryConfig } from "@open-artifacts/core";
import {
  ApiKeyId,
  type ArtifactFormat,
  type ArtifactVisibility,
  type AuthPrincipal,
  type BundleFileInput,
  CreateArtifactRequest,
  CreateShareRequest,
  type DomainError,
  LoginRequest,
  MintApiKeyRequest,
  PublishVersionRequest,
  ShareId,
  UnlockShareRequest,
  UpdateArtifactRequest,
  ValidationError
} from "@open-artifacts/domain";
import type { ServerAppConfig } from "./config.js";
import { buildAppLayer } from "./layers.js";
import { buildOpenApiSpec } from "./openapi.js";
import { TokenBucketLimiter } from "./rate-limit.js";

const SESSION_COOKIE = "oa_session";
const OIDC_TX_COOKIE = "oa_oidc_tx";
const shareUnlockCookieName = (token: string) => `oa_unlock_${token.slice(0, 12)}`;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function buildCookie(
  name: string,
  value: string,
  opts: {
    readonly httpOnly?: boolean;
    readonly path?: string;
    readonly maxAge?: number;
    readonly sameSite?: "Lax" | "Strict" | "None";
    readonly secure?: boolean;
  } = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path ?? "/"}`);
  if (opts.httpOnly !== false) parts.push("HttpOnly");
  parts.push(`SameSite=${opts.sameSite ?? "Lax"}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

async function readBodyBuffer(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw Object.assign(new Error(`Request body exceeds ${maxBytes} bytes`), {
        statusCode: 413
      });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function parseJsonOrMultipartArtifactBody(
  req: http.IncomingMessage,
  maxBytes: number
): Promise<Record<string, unknown>> {
  const contentType = req.headers["content-type"] ?? "";
  const rawBuf = await readBodyBuffer(req, maxBytes);

  if (contentType.includes("multipart/form-data")) {
    const webReq = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Uint8Array(rawBuf)
    });
    const form = await webReq.formData();
    const metaField = form.get("metadata");
    const meta =
      typeof metaField === "string" && metaField.trim().length > 0
        ? (JSON.parse(metaField) as Record<string, unknown>)
        : {};

    const files: Array<BundleFileInput> = [];
    for (const [key, value] of form.entries()) {
      if (key === "metadata") continue;
      if (typeof value === "object" && value !== null && "arrayBuffer" in value) {
        const ab = await value.arrayBuffer();
        const bytes = Buffer.from(ab);
        const fileName =
          key !== "files" && key !== "file" ? key : (value as File).name || "index.html";
        files.push({
          path: fileName,
          content: bytes.toString("base64"),
          encoding: "base64",
          contentType: (value as File).type || undefined
        });
      }
    }
    return {
      ...meta,
      title: meta.title ?? (typeof form.get("title") === "string" ? form.get("title") : undefined),
      format:
        meta.format ?? (typeof form.get("format") === "string" ? form.get("format") : undefined),
      visibility:
        meta.visibility ??
        (typeof form.get("visibility") === "string" ? form.get("visibility") : undefined),
      files: files.length > 0 ? files : meta.files
    };
  }

  if (rawBuf.byteLength === 0) return {};
  return JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>;
}

function mapDomainError(err: DomainError): { readonly status: number; readonly body: Record<string, unknown> } {
  switch (err._tag) {
    case "ValidationError":
      return { status: 400, body: { error: err._tag, message: err.message, field: err.field } };
    case "UnauthorizedError":
      return { status: 401, body: { error: err._tag, message: err.message } };
    case "ForbiddenError":
      return { status: 403, body: { error: err._tag, message: err.message } };
    case "NotFoundError":
      return { status: 404, body: { error: err._tag, message: `${err.resource} not found`, id: err.id } };
    case "ConflictError":
      return { status: 409, body: { error: err._tag, message: err.message } };
    case "ShareExpiredError":
      return { status: 410, body: { error: err._tag, message: err.message } };
    case "ShareLockedError":
      return { status: 423, body: { error: err._tag, message: err.message } };
    case "PayloadTooLargeError":
      return { status: 413, body: { error: err._tag, message: err.message, maxBytes: err.maxBytes } };
    case "CompileError":
      return {
        status: 422,
        body: { error: err._tag, message: err.message, diagnostics: err.diagnostics }
      };
    case "RateLimitedError":
      return {
        status: 429,
        body: { error: err._tag, message: err.message, retryAfterSeconds: err.retryAfterSeconds }
      };
    case "OidcError":
      return { status: 502, body: { error: err._tag, message: err.message } };
    case "StorageError":
    case "DatabaseError":
      return { status: 500, body: { error: err._tag, message: `Internal ${err._tag}: ${err.operation}` } };
  }
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string | string[]> = {}
) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  res.end(payload);
}

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".json": "application/json; charset=utf-8"
};

export function resolveAllowedCorsOrigin(
  originHeader: string | undefined,
  publicBaseUrl: string,
  previewOrigin: string | null
): string | null {
  if (!originHeader) return null;
  const allowed = new Set<string>();
  for (const candidate of [publicBaseUrl, previewOrigin]) {
    if (!candidate) continue;
    try {
      allowed.add(new URL(candidate).origin);
    } catch {
      // ignore invalid configured URL
    }
  }
  return allowed.has(originHeader) ? originHeader : null;
}

export function resolveClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers["x-forwarded-for"];
    const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
    if (raw) {
      const entries = raw
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const rightmost = entries[entries.length - 1];
      if (rightmost) return rightmost;
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

export interface RunningOpenArtifactsServer {
  readonly server: http.Server;
  readonly port: number;
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

export async function startOpenArtifactsServer(
  cfg: ServerAppConfig
): Promise<RunningOpenArtifactsServer> {
  // Support dynamic port: 0 by updating the config object's publicBaseUrl once bound
  const runtimeCfg: { -readonly [K in keyof ServerAppConfig]: ServerAppConfig[K] } = { ...cfg };
  const appLayer = buildAppLayer(runtimeCfg);
  const runtime = ManagedRuntime.make(appLayer);

  const loginLimiter = new TokenBucketLimiter(20, 0.5);
  const unlockLimiter = new TokenBucketLimiter(15, 0.25);

  // Bootstrap initial local owner if local/hybrid auth is enabled
  if (cfg.authMode === "local" || cfg.authMode === "hybrid") {
    await runtime.runPromise(
      Effect.gen(function* () {
        const svc = yield* ArtifactService;
        yield* svc.bootstrapOwner(cfg.bootstrapOwnerEmail, cfg.bootstrapOwnerPassword, "Owner");
      })
    );
  }

  const isHttps = cfg.publicBaseUrl.startsWith("https://");

  const runEffect = async <A>(eff: Effect.Effect<A, DomainError, ArtifactService | AuthService | RegistryConfig>, res: http.ServerResponse, onSuccess: (a: A) => void) => {
    const exit = await runtime.runPromiseExit(eff);
    if (Exit.isSuccess(exit)) {
      onSuccess(exit.value);
      return;
    }
    const failOpt = Cause.failureOption(exit.cause);
    if (failOpt._tag === "Some") {
      const mapped = mapDomainError(failOpt.value);
      sendJson(res, mapped.status, mapped.body);
    } else {
      console.error("[open-artifacts] unexpected defect:", Cause.pretty(exit.cause));
      sendJson(res, 500, { error: "InternalError", message: "Unexpected server error" });
    }
  };

  const resolvePrincipal = (
    req: http.IncomingMessage
  ): Effect.Effect<AuthPrincipal | null, DomainError, ArtifactService> =>
    Effect.gen(function* () {
      const svc = yield* ArtifactService;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
        const token = authHeader.slice(7).trim();
        if (token.length > 0) {
          return yield* svc.authenticateBearerKey(token);
        }
      }
      const cookies = parseCookies(req.headers.cookie);
      const session = cookies[SESSION_COOKIE];
      if (session) {
        const res = yield* svc.authenticateSession(session).pipe(Effect.either);
        if (res._tag === "Right") return res.right;
      }
      return null;
    });

  const requirePrincipal = (
    req: http.IncomingMessage
  ): Effect.Effect<AuthPrincipal, DomainError, ArtifactService> =>
    Effect.gen(function* () {
      const p = yield* resolvePrincipal(req);
      if (!p) {
        return yield* Effect.fail({
          _tag: "UnauthorizedError",
          message: "Authentication required"
        } as unknown as DomainError);
      }
      return p;
    });

  const decodeBody = <A, I>(schema: Schema.Schema<A, I>, raw: unknown) =>
    Schema.decodeUnknown(schema)(raw).pipe(
      Effect.mapError(
        (e) =>
          new ValidationError({
            message: e.message
          })
      )
    );

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const rawUrl = req.url ?? "/";
      const parsedUrl = new URL(rawUrl, `http://${req.headers.host ?? "localhost"}`);
      const pathname = parsedUrl.pathname;
      const clientIp = resolveClientIp(req, Boolean(cfg.trustProxy));

      // Restrictive CORS preflight: only allow configured control-plane and preview origins
      if (method === "OPTIONS") {
        const allowedOrigin = resolveAllowedCorsOrigin(
          req.headers.origin,
          runtimeCfg.publicBaseUrl,
          runtimeCfg.previewOrigin
        );
        const corsHeaders: Record<string, string> = {
          "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
          "Access-Control-Allow-Headers": "Authorization,Content-Type,X-Share-Token",
          Vary: "Origin"
        };
        if (allowedOrigin) {
          corsHeaders["Access-Control-Allow-Origin"] = allowedOrigin;
          corsHeaders["Access-Control-Allow-Credentials"] = "true";
        }
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      // ==================== HEALTH & OPENAPI ====================
      if (method === "GET" && pathname === "/healthz") {
        sendJson(res, 200, { status: "ok" });
        return;
      }

      if (method === "GET" && pathname === "/readyz") {
        await runEffect(
          Effect.flatMap(ArtifactService, (s) => s.healthCheck()),
          res,
          (data) => sendJson(res, 200, data)
        );
        return;
      }

      if (method === "GET" && pathname === "/api/v1/openapi.json") {
        sendJson(res, 200, buildOpenApiSpec(runtimeCfg.publicBaseUrl));
        return;
      }

      if (method === "GET" && pathname === "/api/v1/config") {
        sendJson(res, 200, {
          authMode: cfg.authMode,
          oidcEnabled: cfg.oidc !== null,
          previewOrigin: runtimeCfg.previewOrigin,
          publicBaseUrl: runtimeCfg.publicBaseUrl,
          formats: ["html", "react", "markdown", "svg", "mermaid"]
        });
        return;
      }

      // ==================== PREVIEW GATEWAY (ISOLATED SANDBOX) ====================
      if (method === "GET" && (rawUrl.startsWith("/preview/") || pathname.startsWith("/preview/"))) {
        // Inspect raw URL BEFORE URL normalization to block traversal attempts
        if (rawUrl.includes("..") || rawUrl.toLowerCase().includes("%2e")) {
          sendJson(res, 400, { error: "ValidationError", message: "Path traversal rejected" });
          return;
        }
        const rest = pathname.slice("/preview/".length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx <= 0) {
          sendJson(res, 404, { error: "NotFoundError", message: "Missing preview asset path" });
          return;
        }
        const signedToken = decodeURIComponent(rest.slice(0, slashIdx));
        const assetPath = decodeURIComponent(rest.slice(slashIdx + 1));

        await runEffect(
          Effect.flatMap(ArtifactService, (s) => s.readPreviewAsset(signedToken, assetPath)),
          res,
          (asset) => {
            const separateOrigin = runtimeCfg.previewOrigin !== null;
            const csp = separateOrigin
              ? `default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; frame-ancestors 'self' ${runtimeCfg.publicBaseUrl};`
              : `sandbox allow-scripts allow-forms allow-downloads allow-popups; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:;`;

            const headers: Record<string, string> = {
              "Content-Type": asset.contentType,
              "Content-Security-Policy": csp,
              "X-Content-Type-Options": "nosniff",
              "Referrer-Policy": "no-referrer",
              "X-Robots-Tag": "noindex, nofollow",
              "Cache-Control": "private, max-age=300",
              ETag: asset.etag
            };
            if (separateOrigin) {
              headers["Cross-Origin-Resource-Policy"] = "cross-origin";
            }
            res.writeHead(200, headers);
            res.end(asset.data);
          }
        );
        return;
      }

      // ==================== AUTH ENDPOINTS ====================
      if (method === "POST" && pathname === "/api/v1/auth/login") {
        const limit = loginLimiter.consume(`login:${clientIp}`);
        if (!limit.allowed) {
          sendJson(res, 429, { error: "RateLimitedError", message: "Too many login attempts", retryAfterSeconds: limit.retryAfterSeconds });
          return;
        }
        const raw = await parseJsonOrMultipartArtifactBody(req, 64 * 1024);
        await runEffect(
          Effect.gen(function* () {
            const body = yield* decodeBody(LoginRequest, raw);
            const svc = yield* ArtifactService;
            return yield* svc.loginLocal(body.email, body.password);
          }),
          res,
          ({ user, sessionCookie }) => {
            sendJson(res, 200, { user }, {
              "Set-Cookie": buildCookie(SESSION_COOKIE, sessionCookie, {
                httpOnly: true,
                path: "/",
                maxAge: 60 * 60 * 24 * 7,
                sameSite: "Lax",
                secure: isHttps
              })
            });
          }
        );
        return;
      }

      if (method === "POST" && pathname === "/api/v1/auth/logout") {
        sendJson(res, 200, { ok: true }, {
          "Set-Cookie": buildCookie(SESSION_COOKIE, "", {
            httpOnly: true,
            path: "/",
            maxAge: 0,
            sameSite: "Lax",
            secure: isHttps
          })
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/auth/me") {
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* resolvePrincipal(req);
            return { authenticated: principal !== null, principal: principal ? { userId: principal.userId, email: principal.email, role: principal.role, kind: principal.kind, scopes: [...principal.scopes] } : null };
          }),
          res,
          (data) => sendJson(res, 200, data)
        );
        return;
      }

      if (method === "GET" && pathname === "/api/v1/auth/oidc/start") {
        await runEffect(
          Effect.gen(function* () {
            const auth = yield* AuthService;
            const state = auth.generateToken(16);
            const codeVerifier = auth.generateToken(32);
            const redirectUri = `${runtimeCfg.publicBaseUrl.replace(/\/+$/, "")}/api/v1/auth/oidc/callback`;
            const url = yield* auth.createOidcAuthorizationUrl({ redirectUri, state, codeVerifier });
            return { url, txCookie: JSON.stringify({ state, codeVerifier }) };
          }),
          res,
          ({ url, txCookie }) => {
            res.writeHead(302, {
              Location: url,
              "Set-Cookie": buildCookie(OIDC_TX_COOKIE, txCookie, {
                httpOnly: true,
                path: "/api/v1/auth/oidc",
                maxAge: 600,
                sameSite: "Lax",
                secure: isHttps
              })
            });
            res.end();
          }
        );
        return;
      }

      if (method === "GET" && pathname === "/api/v1/auth/oidc/callback") {
        const code = parsedUrl.searchParams.get("code");
        const state = parsedUrl.searchParams.get("state");
        const cookies = parseCookies(req.headers.cookie);
        let tx: { state?: string; codeVerifier?: string } = {};
        try {
          if (cookies[OIDC_TX_COOKIE]) tx = JSON.parse(cookies[OIDC_TX_COOKIE]);
        } catch {
          // invalid cookie
        }
        if (!code || !state || !tx.state || tx.state !== state || !tx.codeVerifier) {
          sendJson(res, 400, { error: "ValidationError", message: "Invalid OIDC callback state" });
          return;
        }
        const verifier = tx.codeVerifier;
        await runEffect(
          Effect.gen(function* () {
            const auth = yield* AuthService;
            const svc = yield* ArtifactService;
            const redirectUri = `${runtimeCfg.publicBaseUrl.replace(/\/+$/, "")}/api/v1/auth/oidc/callback`;
            const info = yield* auth.exchangeOidcCode({ code, redirectUri, codeVerifier: verifier });
            return yield* svc.loginOrProvisionOidcUser(info);
          }),
          res,
          ({ sessionCookie }) => {
            res.writeHead(302, {
              Location: "/",
              "Set-Cookie": [
                buildCookie(SESSION_COOKIE, sessionCookie, {
                  httpOnly: true,
                  path: "/",
                  maxAge: 60 * 60 * 24 * 7,
                  sameSite: "Lax",
                  secure: isHttps
                }),
                buildCookie(OIDC_TX_COOKIE, "", {
                  httpOnly: true,
                  path: "/api/v1/auth/oidc",
                  maxAge: 0
                })
              ]
            });
            res.end();
          }
        );
        return;
      }

      // ==================== API KEYS ====================
      if (method === "GET" && pathname === "/api/v1/api-keys") {
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* requirePrincipal(req);
            const svc = yield* ArtifactService;
            return yield* svc.listApiKeys(principal);
          }),
          res,
          (keys) => sendJson(res, 200, { apiKeys: keys })
        );
        return;
      }

      if (method === "POST" && pathname === "/api/v1/api-keys") {
        const raw = await parseJsonOrMultipartArtifactBody(req, 64 * 1024);
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* requirePrincipal(req);
            const body = yield* decodeBody(MintApiKeyRequest, raw);
            const svc = yield* ArtifactService;
            return yield* svc.mintApiKey(principal, body);
          }),
          res,
          (data) => sendJson(res, 201, data)
        );
        return;
      }

      const apiKeyDeleteMatch = pathname.match(/^\/api\/v1\/api-keys\/([^/]+)$/);
      if (method === "DELETE" && apiKeyDeleteMatch && apiKeyDeleteMatch[1]) {
        const keyIdRaw = decodeURIComponent(apiKeyDeleteMatch[1]);
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* requirePrincipal(req);
            const keyId = yield* decodeBody(ApiKeyId, keyIdRaw);
            const svc = yield* ArtifactService;
            yield* svc.revokeApiKey(principal, keyId);
          }),
          res,
          () => {
            res.writeHead(204);
            res.end();
          }
        );
        return;
      }

      // ==================== ARTIFACTS ====================
      if (method === "GET" && pathname === "/api/v1/artifacts") {
        const q = parsedUrl.searchParams.get("q") ?? undefined;
        const format = (parsedUrl.searchParams.get("format") as ArtifactFormat | null) ?? undefined;
        const visibility =
          (parsedUrl.searchParams.get("visibility") as ArtifactVisibility | null) ?? undefined;
        const tag = parsedUrl.searchParams.get("tag") ?? undefined;
        const limit = parsedUrl.searchParams.get("limit")
          ? Number(parsedUrl.searchParams.get("limit"))
          : undefined;
        const offset = parsedUrl.searchParams.get("offset")
          ? Number(parsedUrl.searchParams.get("offset"))
          : undefined;

        await runEffect(
          Effect.gen(function* () {
            const principal = yield* resolvePrincipal(req);
            const svc = yield* ArtifactService;
            return yield* svc.listArtifacts(principal, {
              query: q,
              format,
              visibility,
              tag,
              limit,
              offset
            });
          }),
          res,
          (artifacts) => sendJson(res, 200, { artifacts })
        );
        return;
      }

      if (method === "POST" && pathname === "/api/v1/artifacts") {
        const raw = await parseJsonOrMultipartArtifactBody(req, cfg.maxUploadBytes + 1024 * 1024);
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* requirePrincipal(req);
            const body = yield* decodeBody(CreateArtifactRequest, raw);
            const svc = yield* ArtifactService;
            return yield* svc.createArtifact(principal, body);
          }),
          res,
          (data) => sendJson(res, 201, data)
        );
        return;
      }

      // Publish next version
      const publishVersionMatch = pathname.match(/^\/api\/v1\/artifacts\/([^/]+)\/versions$/);
      if (method === "POST" && publishVersionMatch && publishVersionMatch[1]) {
        const idOrSlug = decodeURIComponent(publishVersionMatch[1]);
        const raw = await parseJsonOrMultipartArtifactBody(req, cfg.maxUploadBytes + 1024 * 1024);
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* requirePrincipal(req);
            const body = yield* decodeBody(PublishVersionRequest, raw);
            const svc = yield* ArtifactService;
            return yield* svc.publishVersion(principal, idOrSlug, body);
          }),
          res,
          (data) => sendJson(res, 201, data)
        );
        return;
      }

      // Version files inspection
      const versionFilesMatch = pathname.match(
        /^\/api\/v1\/artifacts\/([^/]+)\/versions\/(\d+)\/files$/
      );
      if (method === "GET" && versionFilesMatch && versionFilesMatch[1] && versionFilesMatch[2]) {
        const idOrSlug = decodeURIComponent(versionFilesMatch[1]);
        const versionNum = Number(versionFilesMatch[2]);
        const shareToken =
          parsedUrl.searchParams.get("shareToken") ??
          (typeof req.headers["x-share-token"] === "string"
            ? req.headers["x-share-token"]
            : undefined);
        const cookies = parseCookies(req.headers.cookie);
        const unlockCookie = shareToken ? cookies[shareUnlockCookieName(shareToken)] : undefined;

        await runEffect(
          Effect.gen(function* () {
            const principal = yield* resolvePrincipal(req);
            const svc = yield* ArtifactService;
            return yield* svc.getVersionFiles(
              { principal, shareToken, shareUnlockCookie: unlockCookie },
              idOrSlug,
              versionNum
            );
          }),
          res,
          (data) => sendJson(res, 200, data)
        );
        return;
      }

      // Version ZIP download
      const versionDownloadMatch = pathname.match(
        /^\/api\/v1\/artifacts\/([^/]+)\/versions\/(\d+)\/download$/
      );
      if (
        method === "GET" &&
        versionDownloadMatch &&
        versionDownloadMatch[1] &&
        versionDownloadMatch[2]
      ) {
        const idOrSlug = decodeURIComponent(versionDownloadMatch[1]);
        const versionNum = Number(versionDownloadMatch[2]);
        const shareToken =
          parsedUrl.searchParams.get("shareToken") ??
          (typeof req.headers["x-share-token"] === "string"
            ? req.headers["x-share-token"]
            : undefined);
        const cookies = parseCookies(req.headers.cookie);
        const unlockCookie = shareToken ? cookies[shareUnlockCookieName(shareToken)] : undefined;

        await runEffect(
          Effect.gen(function* () {
            const principal = yield* resolvePrincipal(req);
            const svc = yield* ArtifactService;
            return yield* svc.downloadVersionZip(
              { principal, shareToken, shareUnlockCookie: unlockCookie },
              idOrSlug,
              versionNum
            );
          }),
          res,
          ({ filename, data }) => {
            res.writeHead(200, {
              "Content-Type": "application/zip",
              "Content-Disposition": `attachment; filename="${filename}"`,
              "X-Content-Type-Options": "nosniff"
            });
            res.end(data);
          }
        );
        return;
      }

      // Shares for artifact
      const sharesCollectionMatch = pathname.match(/^\/api\/v1\/artifacts\/([^/]+)\/shares$/);
      if (sharesCollectionMatch && sharesCollectionMatch[1]) {
        const idOrSlug = decodeURIComponent(sharesCollectionMatch[1]);
        if (method === "GET") {
          await runEffect(
            Effect.gen(function* () {
              const principal = yield* requirePrincipal(req);
              const svc = yield* ArtifactService;
              return yield* svc.listShareLinks(principal, idOrSlug);
            }),
            res,
            (shares) => sendJson(res, 200, { shares })
          );
          return;
        }
        if (method === "POST") {
          const raw = await parseJsonOrMultipartArtifactBody(req, 64 * 1024);
          await runEffect(
            Effect.gen(function* () {
              const principal = yield* requirePrincipal(req);
              const body = yield* decodeBody(CreateShareRequest, raw);
              const svc = yield* ArtifactService;
              return yield* svc.createShareLink(principal, idOrSlug, body);
            }),
            res,
            (data) => sendJson(res, 201, data)
          );
          return;
        }
      }

      const shareRevokeMatch = pathname.match(
        /^\/api\/v1\/artifacts\/([^/]+)\/shares\/([^/]+)$/
      );
      if (method === "DELETE" && shareRevokeMatch && shareRevokeMatch[1] && shareRevokeMatch[2]) {
        const idOrSlug = decodeURIComponent(shareRevokeMatch[1]);
        const shareIdRaw = decodeURIComponent(shareRevokeMatch[2]);
        await runEffect(
          Effect.gen(function* () {
            const principal = yield* requirePrincipal(req);
            const shareId = yield* decodeBody(ShareId, shareIdRaw);
            const svc = yield* ArtifactService;
            yield* svc.revokeShareLink(principal, idOrSlug, shareId);
          }),
          res,
          () => {
            res.writeHead(204);
            res.end();
          }
        );
        return;
      }

      // Single artifact GET / PATCH / DELETE
      const artifactItemMatch = pathname.match(/^\/api\/v1\/artifacts\/([^/]+)$/);
      if (artifactItemMatch && artifactItemMatch[1]) {
        const idOrSlug = decodeURIComponent(artifactItemMatch[1]);
        if (method === "GET") {
          const vParam = parsedUrl.searchParams.get("v");
          const requestedVersion = vParam ? Number(vParam) : undefined;
          await runEffect(
            Effect.gen(function* () {
              const principal = yield* resolvePrincipal(req);
              const svc = yield* ArtifactService;
              return yield* svc.getArtifactDetail(principal, idOrSlug, requestedVersion);
            }),
            res,
            (data) => sendJson(res, 200, data)
          );
          return;
        }
        if (method === "PATCH") {
          const raw = await parseJsonOrMultipartArtifactBody(req, 64 * 1024);
          await runEffect(
            Effect.gen(function* () {
              const principal = yield* requirePrincipal(req);
              const body = yield* decodeBody(UpdateArtifactRequest, raw);
              const svc = yield* ArtifactService;
              return yield* svc.updateArtifact(principal, idOrSlug, body);
            }),
            res,
            (artifact) => sendJson(res, 200, { artifact })
          );
          return;
        }
        if (method === "DELETE") {
          await runEffect(
            Effect.gen(function* () {
              const principal = yield* requirePrincipal(req);
              const svc = yield* ArtifactService;
              yield* svc.deleteArtifact(principal, idOrSlug);
            }),
            res,
            () => {
              res.writeHead(204);
              res.end();
            }
          );
          return;
        }
      }

      // ==================== SHARE RESOLUTION & UNLOCK ====================
      const shareUnlockMatch = pathname.match(/^\/api\/v1\/shares\/([^/]+)\/unlock$/);
      if (method === "POST" && shareUnlockMatch && shareUnlockMatch[1]) {
        const token = decodeURIComponent(shareUnlockMatch[1]);
        const limit = unlockLimiter.consume(`unlock:${clientIp}:${token}`);
        if (!limit.allowed) {
          sendJson(res, 429, { error: "RateLimitedError", message: "Too many passcode attempts", retryAfterSeconds: limit.retryAfterSeconds });
          return;
        }
        const raw = await parseJsonOrMultipartArtifactBody(req, 16 * 1024);
        await runEffect(
          Effect.gen(function* () {
            const body = yield* decodeBody(UnlockShareRequest, raw);
            const svc = yield* ArtifactService;
            return yield* svc.unlockShareLink(token, body.passcode);
          }),
          res,
          ({ unlockCookie }) => {
            sendJson(res, 200, { unlocked: true }, {
              "Set-Cookie": buildCookie(shareUnlockCookieName(token), unlockCookie, {
                httpOnly: true,
                path: "/",
                maxAge: 60 * 60 * 12,
                sameSite: "Lax",
                secure: isHttps
              })
            });
          }
        );
        return;
      }

      const shareResolveMatch = pathname.match(/^\/api\/v1\/shares\/([^/]+)\/resolve$/);
      if (method === "GET" && shareResolveMatch && shareResolveMatch[1]) {
        const token = decodeURIComponent(shareResolveMatch[1]);
        const cookies = parseCookies(req.headers.cookie);
        const unlockCookie = cookies[shareUnlockCookieName(token)];
        await runEffect(
          Effect.flatMap(ArtifactService, (s) => s.resolveShareLink(token, unlockCookie)),
          res,
          (data) =>
            sendJson(res, 200, data, {
              "X-Robots-Tag": "noindex, nofollow"
            })
        );
        return;
      }

      // ==================== STATIC WEB UI (SPA) ====================
      if (method === "GET" && !pathname.startsWith("/api/")) {
        const absDist = path.resolve(cfg.webDistDir);
        const cleanRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const candidate = path.resolve(absDist, cleanRel);
        const isSafe = candidate.startsWith(absDist) && fs.existsSync(candidate) && fs.statSync(candidate).isFile();

        const extraHeaders: Record<string, string> = {
          "X-Content-Type-Options": "nosniff"
        };
        if (pathname.startsWith("/s/")) {
          extraHeaders["X-Robots-Tag"] = "noindex, nofollow";
        }

        if (isSafe) {
          const ext = path.extname(candidate).toLowerCase();
          res.writeHead(200, {
            "Content-Type": STATIC_MIME[ext] ?? "application/octet-stream",
            "Cache-Control": cleanRel.startsWith("assets/")
              ? "public, max-age=31536000, immutable"
              : "no-cache",
            ...extraHeaders
          });
          fs.createReadStream(candidate).pipe(res);
          return;
        }

        const spaIndex = path.join(absDist, "index.html");
        if (fs.existsSync(spaIndex)) {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-cache",
            ...extraHeaders
          });
          fs.createReadStream(spaIndex).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: "NotFoundError", message: `Route not found: ${method} ${pathname}` });
    } catch (err: unknown) {
      const e = err as { statusCode?: number; message?: string };
      if (e?.statusCode === 413) {
        sendJson(res, 413, { error: "PayloadTooLargeError", message: e.message ?? "Payload too large" });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { error: "ValidationError", message: "Invalid JSON request body" });
        return;
      }
      console.error("[open-artifacts] unhandled request error:", err);
      sendJson(res, 500, { error: "InternalError", message: "Internal server error" });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, cfg.host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const resolvedBaseUrl = cfg.port === 0 ? `http://127.0.0.1:${boundPort}` : cfg.publicBaseUrl;
  runtimeCfg.publicBaseUrl = resolvedBaseUrl;

  return {
    server,
    port: boundPort,
    baseUrl: resolvedBaseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.dispose();
    }
  };
}
