import { Layer } from "effect";
import { AuthServiceLive } from "@open-artifacts/adapter-auth";
import { EsbuildCompilerLive } from "@open-artifacts/adapter-compiler";
import { PostgresReposLive, SqliteReposLive } from "@open-artifacts/adapter-db-sql";
import { LocalFsArtifactStoreLive } from "@open-artifacts/adapter-storage-fs";
import { S3ArtifactStoreLive } from "@open-artifacts/adapter-storage-s3";
import { ArtifactServiceLive, RegistryConfig } from "@open-artifacts/core";
import type { ServerAppConfig } from "./config.js";

export function buildAppLayer(cfg: ServerAppConfig) {
  const registryConfigLayer = Layer.succeed(RegistryConfig, {
    get publicBaseUrl() {
      return cfg.publicBaseUrl;
    },
    get previewOrigin() {
      return cfg.previewOrigin;
    },
    maxUploadBytes: cfg.maxUploadBytes,
    maxFilesPerBundle: cfg.maxFilesPerBundle,
    previewTokenTtlSeconds: cfg.previewTokenTtlSeconds
  });

  const storageLayer =
    cfg.storageDriver === "s3" && cfg.s3
      ? S3ArtifactStoreLive(cfg.s3)
      : LocalFsArtifactStoreLive({ rootDir: cfg.fsStorageDir });

  const dbLayer =
    cfg.dbDriver === "postgres" && cfg.databaseUrl
      ? PostgresReposLive(cfg.databaseUrl)
      : SqliteReposLive(cfg.sqlitePath);

  const authLayer = AuthServiceLive({
    sessionSecret: cfg.sessionSecret,
    previewSigningSecret: cfg.previewSigningSecret,
    oidc: cfg.oidc
  });

  const compilerLayer = EsbuildCompilerLive({
    maxUploadBytes: cfg.maxUploadBytes,
    maxFilesPerBundle: cfg.maxFilesPerBundle,
    compilerTimeoutMs: cfg.compilerTimeoutMs
  });

  const infraLayer = Layer.mergeAll(
    registryConfigLayer,
    storageLayer,
    dbLayer,
    authLayer,
    compilerLayer
  );

  return Layer.merge(infraLayer, ArtifactServiceLive.pipe(Layer.provide(infraLayer)));
}
