import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual
} from "node:crypto";
import { Effect, Layer, Schema } from "effect";
import {
  AuthService,
  type AuthServiceShape,
  type OidcUserInfo,
  type PreviewTokenClaims,
  type SessionClaims
} from "@open-artifacts/core";
import {
  ArtifactId,
  OidcError,
  ShareId,
  SignedPreviewToken,
  UnauthorizedError,
  UserId,
  VersionNumber
} from "@open-artifacts/domain";

export interface OidcConfig {
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scopes?: string;
}

export interface AuthAdapterConfig {
  readonly sessionSecret: string;
  readonly previewSigningSecret: string;
  readonly oidc?: OidcConfig | null;
}

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

function hmacSign(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

function constantTimeStrEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function encodeSignedToken(payload: unknown, secret: string): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacSign(b64, secret);
  return `${b64}.${sig}`;
}

function decodeSignedToken<T>(token: string, secret: string): T | null {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const b64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = hmacSign(b64, secret);
  if (!constantTimeStrEqual(sig, expected)) return null;
  try {
    return JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

interface OidcDiscoveryDoc {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
}

export function makeAuthService(config: AuthAdapterConfig): AuthServiceShape {
  let cachedDiscovery: OidcDiscoveryDoc | null = null;

  const getDiscovery = async (): Promise<OidcDiscoveryDoc> => {
    if (!config.oidc) {
      throw new Error("OIDC is not configured");
    }
    if (cachedDiscovery) return cachedDiscovery;
    const wellKnown = `${config.oidc.issuerUrl.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const res = await fetch(wellKnown);
    if (!res.ok) {
      throw new Error(`OIDC discovery failed (${res.status}) at ${wellKnown}`);
    }
    const doc = (await res.json()) as OidcDiscoveryDoc;
    if (!doc.authorization_endpoint || !doc.token_endpoint) {
      throw new Error("OIDC discovery document missing required endpoints");
    }
    cachedDiscovery = doc;
    return doc;
  };

  return {
    hashSecret: (plaintext) =>
      Effect.promise(async () => {
        const salt = randomBytes(16);
        const derived = await scryptAsync(plaintext, salt);
        return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
      }),

    verifySecret: (plaintext, storedHash) =>
      Effect.promise(async () => {
        const parts = storedHash.split("$");
        if (parts.length !== 3 || parts[0] !== "scrypt") return false;
        const saltHex = parts[1];
        const keyHex = parts[2];
        if (!saltHex || !keyHex) return false;
        const salt = Buffer.from(saltHex, "hex");
        const expected = Buffer.from(keyHex, "hex");
        const actual = await scryptAsync(plaintext, salt);
        if (actual.length !== expected.length) return false;
        return timingSafeEqual(actual, expected);
      }),

    generateApiKey: () =>
      Effect.sync(() => {
        const raw = randomBytes(28).toString("base64url");
        const plaintext = `oa_live_${raw}`;
        const prefix = plaintext.slice(0, 14);
        const hash = createHash("sha256").update(plaintext).digest("hex");
        return { plaintext, prefix, hash };
      }),

    hashApiKey: (plaintext) => createHash("sha256").update(plaintext).digest("hex"),

    generateToken: (bytes = 16) => randomBytes(bytes).toString("base64url"),

    signSessionCookie: (claims) => encodeSignedToken(claims, config.sessionSecret),

    verifySessionCookie: (cookie, nowMs) =>
      Effect.suspend(() => {
        const decoded = decodeSignedToken<SessionClaims>(cookie, config.sessionSecret);
        if (!decoded || typeof decoded.exp !== "number" || typeof decoded.userId !== "string") {
          return Effect.fail(new UnauthorizedError({ message: "Invalid session cookie" }));
        }
        if (Math.floor(nowMs / 1000) >= decoded.exp) {
          return Effect.fail(new UnauthorizedError({ message: "Session expired" }));
        }
        return Effect.succeed({
          userId: Schema.decodeSync(UserId)(decoded.userId),
          email: decoded.email,
          role: decoded.role,
          exp: decoded.exp
        });
      }),

    signShareUnlockCookie: (shareToken, nowMs) =>
      encodeSignedToken(
        {
          t: shareToken,
          exp: Math.floor(nowMs / 1000) + 60 * 60 * 12 // 12h unlock window
        },
        config.sessionSecret
      ),

    verifyShareUnlockCookie: (shareToken, cookie, nowMs) => {
      const decoded = decodeSignedToken<{ t: string; exp: number }>(cookie, config.sessionSecret);
      if (!decoded || typeof decoded.t !== "string" || typeof decoded.exp !== "number") {
        return false;
      }
      if (Math.floor(nowMs / 1000) >= decoded.exp) return false;
      return constantTimeStrEqual(decoded.t, shareToken);
    },

    signPreviewToken: (claims) =>
      Schema.decodeSync(SignedPreviewToken)(
        encodeSignedToken(claims, config.previewSigningSecret)
      ),

    verifyPreviewToken: (token, nowMs) =>
      Effect.suspend(() => {
        const decoded = decodeSignedToken<{
          artifactId: string;
          versionNumber: number;
          shareId?: string;
          exp: number;
        }>(token, config.previewSigningSecret);
        if (
          !decoded ||
          typeof decoded.artifactId !== "string" ||
          typeof decoded.versionNumber !== "number" ||
          typeof decoded.exp !== "number"
        ) {
          return Effect.fail(new UnauthorizedError({ message: "Invalid preview token" }));
        }
        if (Math.floor(nowMs / 1000) >= decoded.exp) {
          return Effect.fail(new UnauthorizedError({ message: "Preview token expired" }));
        }
        return Effect.succeed({
          artifactId: Schema.decodeSync(ArtifactId)(decoded.artifactId),
          versionNumber: Schema.decodeSync(VersionNumber)(decoded.versionNumber),
          shareId: decoded.shareId ? Schema.decodeSync(ShareId)(decoded.shareId) : undefined,
          exp: decoded.exp
        });
      }),

    isOidcEnabled: () => Boolean(config.oidc),

    createOidcAuthorizationUrl: ({ redirectUri, state, codeVerifier }) =>
      Effect.tryPromise({
        try: async () => {
          if (!config.oidc) throw new Error("OIDC not configured");
          const doc = await getDiscovery();
          const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
          const url = new URL(doc.authorization_endpoint);
          url.searchParams.set("response_type", "code");
          url.searchParams.set("client_id", config.oidc.clientId);
          url.searchParams.set("redirect_uri", redirectUri);
          url.searchParams.set("scope", config.oidc.scopes ?? "openid profile email");
          url.searchParams.set("state", state);
          url.searchParams.set("code_challenge", challenge);
          url.searchParams.set("code_challenge_method", "S256");
          return url.toString();
        },
        catch: (cause) => new OidcError({ message: "Failed to build OIDC authorization URL", cause })
      }),

    exchangeOidcCode: ({ code, redirectUri, codeVerifier }) =>
      Effect.tryPromise({
        try: async (): Promise<OidcUserInfo> => {
          if (!config.oidc) throw new Error("OIDC not configured");
          const doc = await getDiscovery();
          const body = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: config.oidc.clientId,
            client_secret: config.oidc.clientSecret,
            code_verifier: codeVerifier
          });
          const tokenRes = await fetch(doc.token_endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body
          });
          if (!tokenRes.ok) {
            throw new Error(`OIDC token exchange failed (${tokenRes.status})`);
          }
          const tokens = (await tokenRes.json()) as {
            access_token?: string;
            id_token?: string;
          };

          // Prefer userinfo endpoint if available; fallback to decoding ID token claims
          if (doc.userinfo_endpoint && tokens.access_token) {
            const uRes = await fetch(doc.userinfo_endpoint, {
              headers: { Authorization: `Bearer ${tokens.access_token}` }
            });
            if (uRes.ok) {
              const info = (await uRes.json()) as {
                sub?: string;
                email?: string;
                name?: string;
              };
              if (info.sub && info.email) {
                return { sub: info.sub, email: info.email, name: info.name ?? info.email };
              }
            }
          }

          if (tokens.id_token) {
            const segments = tokens.id_token.split(".");
            if (segments.length >= 2 && segments[1]) {
              const payload = JSON.parse(
                Buffer.from(segments[1], "base64url").toString("utf8")
              ) as { sub?: string; email?: string; name?: string };
              if (payload.sub && payload.email) {
                return {
                  sub: payload.sub,
                  email: payload.email,
                  name: payload.name ?? payload.email
                };
              }
            }
          }
          throw new Error("OIDC provider did not return sub and email claims");
        },
        catch: (cause) => new OidcError({ message: "OIDC code exchange failed", cause })
      })
  };
}

export const AuthServiceLive = (config: AuthAdapterConfig) =>
  Layer.succeed(AuthService, makeAuthService(config));
