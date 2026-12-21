import { randomBytes } from "node:crypto";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Config, Effect, Option } from "effect";

export interface ServerAppConfig {
  readonly host: string;
  readonly port: number;
  readonly publicBaseUrl: string;
  readonly previewOrigin: string | null;
  readonly sessionSecret: string;
  readonly previewSigningSecret: string;
  readonly storageDriver: "fs" | "s3";
  readonly fsStorageDir: string;
  readonly s3?: {
    readonly endpoint?: string;
    readonly region: string;
    readonly bucket: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly forcePathStyle: boolean;
    readonly keyPrefix?: string;
  };
  readonly dbDriver: "sqlite" | "postgres";
  readonly sqlitePath: string;
  readonly databaseUrl?: string;
  readonly authMode: "local" | "oidc" | "hybrid";
  readonly bootstrapOwnerEmail: string;
  readonly bootstrapOwnerPassword: string;
  readonly oidc: {
    readonly issuerUrl: string;
    readonly clientId: string;
    readonly clientSecret: string;
    readonly scopes?: string;
  } | null;
  readonly maxUploadBytes: number;
  readonly maxFilesPerBundle: number;
  readonly compilerTimeoutMs: number;
  readonly previewTokenTtlSeconds: number;
  readonly webDistDir: string;
  readonly trustProxy?: boolean;
}

const defaultWebDistDir = () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../web/dist");
};

const INSECURE_PLACEHOLDER_SECRETS = new Set([
  "",
  "changeme123",
  "change-me-strong-password",
  "replace-with-32-byte-random-hex",
  "change-me-session-secret-32-bytes",
  "change-me-preview-secret-32-bytes",
  "REPLACE_WITH_32_BYTE_HEX",
  "REPLACE_WITH_STRONG_PASSWORD"
]);

export function assertProductionConfigSafety(input: {
  readonly nodeEnv: string | undefined;
  readonly authMode: "local" | "oidc" | "hybrid";
  readonly hasSessionSecret: boolean;
  readonly sessionSecret: string;
  readonly hasPreviewSigningSecret: boolean;
  readonly previewSigningSecret: string;
  readonly hasBootstrapPassword: boolean;
  readonly bootstrapOwnerPassword: string;
}): void {
  if (input.nodeEnv !== "production") return;

  const problems: string[] = [];
  if (!input.hasSessionSecret || INSECURE_PLACEHOLDER_SECRETS.has(input.sessionSecret.trim())) {
    problems.push("SESSION_SECRET must be set to a strong random value (e.g. `openssl rand -hex 32`)");
  }
  if (
    !input.hasPreviewSigningSecret ||
    INSECURE_PLACEHOLDER_SECRETS.has(input.previewSigningSecret.trim())
  ) {
    problems.push(
      "PREVIEW_SIGNING_SECRET must be set to a strong random value (e.g. `openssl rand -hex 32`)"
    );
  }
  if (
    (input.authMode === "local" || input.authMode === "hybrid") &&
    (!input.hasBootstrapPassword ||
      INSECURE_PLACEHOLDER_SECRETS.has(input.bootstrapOwnerPassword.trim()))
  ) {
    problems.push(
      "BOOTSTRAP_OWNER_PASSWORD must be set to a strong non-default password when AUTH_MODE is local or hybrid"
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `Refusing to start in NODE_ENV=production with insecure configuration:\n- ${problems.join("\n- ")}`
    );
  }
}

export const loadServerConfig = Effect.gen(function* () {
  const host = yield* Config.string("HOST").pipe(Config.withDefault("0.0.0.0"));
  const port = yield* Config.integer("PORT").pipe(Config.withDefault(3000));
  const publicBaseUrl = yield* Config.string("PUBLIC_BASE_URL").pipe(
    Config.withDefault(`http://localhost:${port}`)
  );
  const previewOriginOpt = yield* Config.option(Config.string("PREVIEW_ORIGIN"));
  const previewOrigin = Option.getOrNull(previewOriginOpt)?.trim() || null;

  const sessionSecretOpt = yield* Config.option(Config.string("SESSION_SECRET"));
  const sessionSecret = Option.isSome(sessionSecretOpt) && sessionSecretOpt.value.trim().length > 0
    ? sessionSecretOpt.value
    : randomBytes(32).toString("hex");
  const previewSigningSecretOpt = yield* Config.option(Config.string("PREVIEW_SIGNING_SECRET"));
  const previewSigningSecret =
    Option.isSome(previewSigningSecretOpt) && previewSigningSecretOpt.value.trim().length > 0
      ? previewSigningSecretOpt.value
      : randomBytes(32).toString("hex");

  const storageDriverRaw = yield* Config.string("STORAGE_DRIVER").pipe(Config.withDefault("fs"));
  const storageDriver: "fs" | "s3" = storageDriverRaw === "s3" ? "s3" : "fs";
  const fsStorageDir = yield* Config.string("FS_STORAGE_DIR").pipe(
    Config.withDefault(path.resolve(process.cwd(), ".data/blobs"))
  );

  let s3: ServerAppConfig["s3"] = undefined;
  if (storageDriver === "s3") {
    const endpointOpt = yield* Config.option(Config.string("S3_ENDPOINT"));
    const region = yield* Config.string("S3_REGION").pipe(Config.withDefault("us-east-1"));
    const bucket = yield* Config.string("S3_BUCKET");
    const accessKeyId = yield* Config.string("S3_ACCESS_KEY_ID");
    const secretAccessKey = yield* Config.string("S3_SECRET_ACCESS_KEY");
    const forcePathStyle = yield* Config.boolean("S3_FORCE_PATH_STYLE").pipe(Config.withDefault(false));
    const keyPrefixOpt = yield* Config.option(Config.string("S3_KEY_PREFIX"));
    s3 = {
      endpoint: Option.getOrUndefined(endpointOpt),
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle,
      keyPrefix: Option.getOrUndefined(keyPrefixOpt)
    };
  }

  const dbDriverRaw = yield* Config.string("DB_DRIVER").pipe(Config.withDefault("sqlite"));
  const dbDriver: "sqlite" | "postgres" = dbDriverRaw === "postgres" ? "postgres" : "sqlite";
  const sqlitePath = yield* Config.string("SQLITE_PATH").pipe(
    Config.withDefault(path.resolve(process.cwd(), ".data/artifacts.db"))
  );
  const databaseUrlOpt = yield* Config.option(Config.string("DATABASE_URL"));

  const authModeRaw = yield* Config.string("AUTH_MODE").pipe(Config.withDefault("local"));
  const authMode: "local" | "oidc" | "hybrid" =
    authModeRaw === "oidc" || authModeRaw === "hybrid" ? authModeRaw : "local";

  const bootstrapOwnerEmail = yield* Config.string("BOOTSTRAP_OWNER_EMAIL").pipe(
    Config.withDefault("admin@localhost")
  );
  const bootstrapOwnerPasswordOpt = yield* Config.option(Config.string("BOOTSTRAP_OWNER_PASSWORD"));
  const bootstrapOwnerPassword =
    Option.isSome(bootstrapOwnerPasswordOpt) && bootstrapOwnerPasswordOpt.value.trim().length > 0
      ? bootstrapOwnerPasswordOpt.value
      : "changeme123";

  assertProductionConfigSafety({
    nodeEnv: process.env.NODE_ENV,
    authMode,
    hasSessionSecret: Option.isSome(sessionSecretOpt) && sessionSecretOpt.value.trim().length > 0,
    sessionSecret,
    hasPreviewSigningSecret:
      Option.isSome(previewSigningSecretOpt) && previewSigningSecretOpt.value.trim().length > 0,
    previewSigningSecret,
    hasBootstrapPassword:
      Option.isSome(bootstrapOwnerPasswordOpt) && bootstrapOwnerPasswordOpt.value.trim().length > 0,
    bootstrapOwnerPassword
  });

  const oidcIssuerOpt = yield* Config.option(Config.string("OIDC_ISSUER_URL"));
  const oidcClientIdOpt = yield* Config.option(Config.string("OIDC_CLIENT_ID"));
  const oidcClientSecretOpt = yield* Config.option(Config.string("OIDC_CLIENT_SECRET"));
  const oidcScopesOpt = yield* Config.option(Config.string("OIDC_SCOPES"));

  const oidc =
    Option.isSome(oidcIssuerOpt) &&
    Option.isSome(oidcClientIdOpt) &&
    Option.isSome(oidcClientSecretOpt)
      ? {
          issuerUrl: oidcIssuerOpt.value,
          clientId: oidcClientIdOpt.value,
          clientSecret: oidcClientSecretOpt.value,
          scopes: Option.getOrUndefined(oidcScopesOpt)
        }
      : null;

  const maxUploadBytes = yield* Config.integer("MAX_UPLOAD_BYTES").pipe(
    Config.withDefault(25 * 1024 * 1024)
  );
  const maxFilesPerBundle = yield* Config.integer("MAX_FILES_PER_BUNDLE").pipe(
    Config.withDefault(200)
  );
  const compilerTimeoutMs = yield* Config.integer("COMPILER_TIMEOUT_MS").pipe(
    Config.withDefault(10_000)
  );
  const previewTokenTtlSeconds = yield* Config.integer("PREVIEW_TOKEN_TTL_SECONDS").pipe(
    Config.withDefault(600)
  );
  const webDistDir = yield* Config.string("WEB_DIST_DIR").pipe(
    Config.withDefault(defaultWebDistDir())
  );
  const trustProxy = yield* Config.boolean("TRUST_PROXY").pipe(Config.withDefault(false));

  const cfg: ServerAppConfig = {
    host,
    port,
    publicBaseUrl,
    previewOrigin,
    sessionSecret,
    previewSigningSecret,
    storageDriver,
    fsStorageDir,
    s3,
    dbDriver,
    sqlitePath,
    databaseUrl: Option.getOrUndefined(databaseUrlOpt),
    authMode,
    bootstrapOwnerEmail,
    bootstrapOwnerPassword,
    oidc,
    maxUploadBytes,
    maxFilesPerBundle,
    compilerTimeoutMs,
    previewTokenTtlSeconds,
    webDistDir,
    trustProxy
  };
  return cfg;
});
