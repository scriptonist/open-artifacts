import { Effect, Layer, Schema } from "effect";
import {
  type ApiKeyInternal,
  DatabaseRepos,
  type DatabaseReposShape,
  type ShareLinkInternal,
  type UserInternal
} from "@open-artifacts/core";
import {
  ApiKeyId,
  type ApiKeyPublic,
  type ApiKeyScope,
  type Artifact,
  type ArtifactFormat,
  ArtifactId,
  type ArtifactVersion,
  type ArtifactVisibility,
  type AuthProviderKind,
  type CompileStatus,
  ConflictError,
  DatabaseError,
  type ManifestFileEntry,
  NotFoundError,
  SafeRelativePath,
  ShareId,
  type ShareLink,
  ShareToken,
  Slug,
  UserId,
  type UserRole,
  VersionId,
  VersionNumber
} from "@open-artifacts/domain";
import {
  type SqlExecutor,
  type SqlParam,
  type SqlRow,
  isUniqueConstraintError,
  makePostgresExecutor,
  makeSqliteExecutor
} from "./driver.js";

function mapUserRow(r: SqlRow): UserInternal {
  return {
    id: Schema.decodeSync(UserId)(String(r.id)),
    email: String(r.email),
    displayName: String(r.display_name),
    role: String(r.role) as UserRole,
    authProvider: String(r.auth_provider) as AuthProviderKind,
    externalSub: r.external_sub === null || r.external_sub === undefined ? null : String(r.external_sub),
    passwordHash: r.password_hash === null || r.password_hash === undefined ? null : String(r.password_hash),
    createdAt: String(r.created_at)
  };
}

function mapApiKeyRow(r: SqlRow): ApiKeyInternal {
  return {
    id: Schema.decodeSync(ApiKeyId)(String(r.id)),
    userId: Schema.decodeSync(UserId)(String(r.user_id)),
    name: String(r.name),
    keyPrefix: String(r.key_prefix),
    keyHash: String(r.key_hash),
    scopes: JSON.parse(String(r.scopes_json)) as ReadonlyArray<ApiKeyScope>,
    expiresAt: r.expires_at ? String(r.expires_at) : null,
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
    revokedAt: r.revoked_at ? String(r.revoked_at) : null,
    createdAt: String(r.created_at)
  };
}

function mapArtifactRow(r: SqlRow): Artifact {
  return {
    id: Schema.decodeSync(ArtifactId)(String(r.id)),
    slug: Schema.decodeSync(Slug)(String(r.slug)),
    ownerId: Schema.decodeSync(UserId)(String(r.owner_id)),
    title: String(r.title),
    description: String(r.description),
    format: String(r.format) as ArtifactFormat,
    visibility: String(r.visibility) as ArtifactVisibility,
    tags: JSON.parse(String(r.tags_json)) as ReadonlyArray<string>,
    latestVersion: Schema.decodeSync(VersionNumber)(Number(r.latest_version)),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  };
}

function mapVersionRow(r: SqlRow): ArtifactVersion {
  return {
    id: Schema.decodeSync(VersionId)(String(r.id)),
    artifactId: Schema.decodeSync(ArtifactId)(String(r.artifact_id)),
    versionNumber: Schema.decodeSync(VersionNumber)(Number(r.version_number)),
    entryFile: Schema.decodeSync(SafeRelativePath)(String(r.entry_file)),
    manifest: JSON.parse(String(r.manifest_json)) as ReadonlyArray<ManifestFileEntry>,
    distManifest: JSON.parse(String(r.dist_manifest_json)) as ReadonlyArray<ManifestFileEntry>,
    contentHash: String(r.content_hash),
    totalBytes: Number(r.total_bytes),
    storagePrefix: String(r.storage_prefix),
    compileStatus: String(r.compile_status) as CompileStatus,
    compileLog: r.compile_log ? String(r.compile_log) : null,
    createdBy: Schema.decodeSync(UserId)(String(r.created_by)),
    createdAt: String(r.created_at)
  };
}

function mapShareRow(r: SqlRow): ShareLinkInternal {
  const passcodeHash = r.passcode_hash ? String(r.passcode_hash) : null;
  return {
    id: Schema.decodeSync(ShareId)(String(r.id)),
    artifactId: Schema.decodeSync(ArtifactId)(String(r.artifact_id)),
    pinnedVersion:
      r.pinned_version !== null && r.pinned_version !== undefined
        ? Schema.decodeSync(VersionNumber)(Number(r.pinned_version))
        : null,
    token: Schema.decodeSync(ShareToken)(String(r.token)),
    label: String(r.label),
    hasPasscode: passcodeHash !== null,
    passcodeHash,
    expiresAt: r.expires_at ? String(r.expires_at) : null,
    viewCount: Number(r.view_count ?? 0),
    revokedAt: r.revoked_at ? String(r.revoked_at) : null,
    createdBy: Schema.decodeSync(UserId)(String(r.created_by)),
    createdAt: String(r.created_at)
  };
}

export function makeSqlDatabaseRepos(executor: SqlExecutor): DatabaseReposShape {
  return {
    healthCheck: () =>
      Effect.tryPromise({
        try: async () => {
          await executor.query("SELECT 1 AS ok");
        },
        catch: (cause) => new DatabaseError({ operation: "healthCheck", cause })
      }),

    findUserById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query("SELECT * FROM users WHERE id = $1", [id]);
          return rows[0] ? mapUserRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findUserById", cause })
      }),

    findUserByEmail: (email) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query("SELECT * FROM users WHERE email = $1", [email]);
          return rows[0] ? mapUserRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findUserByEmail", cause })
      }),

    findUserByExternalSub: (provider, sub) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM users WHERE auth_provider = $1 AND external_sub = $2",
            [provider, sub]
          );
          return rows[0] ? mapUserRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findUserByExternalSub", cause })
      }),

    countUsers: () =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query("SELECT COUNT(*) AS cnt FROM users");
          return Number(rows[0]?.cnt ?? 0);
        },
        catch: (cause) => new DatabaseError({ operation: "countUsers", cause })
      }),

    insertUser: (user) =>
      Effect.tryPromise({
        try: async () => {
          await executor.execute(
            `INSERT INTO users (id, email, display_name, role, auth_provider, external_sub, password_hash, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              user.id,
              user.email,
              user.displayName,
              user.role,
              user.authProvider,
              user.externalSub,
              user.passwordHash,
              user.createdAt
            ]
          );
          return user;
        },
        catch: (cause) => {
          if (isUniqueConstraintError(cause)) {
            return new ConflictError({ message: `User with email ${user.email} already exists` });
          }
          return new DatabaseError({ operation: "insertUser", cause });
        }
      }),

    insertApiKey: (key) =>
      Effect.tryPromise({
        try: async () => {
          await executor.execute(
            `INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, scopes_json, expires_at, last_used_at, revoked_at, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              key.id,
              key.userId,
              key.name,
              key.keyPrefix,
              key.keyHash,
              JSON.stringify(key.scopes),
              key.expiresAt,
              key.lastUsedAt,
              key.revokedAt,
              key.createdAt
            ]
          );
          return key;
        },
        catch: (cause) => new DatabaseError({ operation: "insertApiKey", cause })
      }),

    findApiKeyByHash: (keyHash) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query("SELECT * FROM api_keys WHERE key_hash = $1", [keyHash]);
          return rows[0] ? mapApiKeyRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findApiKeyByHash", cause })
      }),

    listApiKeysByUser: (userId) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC",
            [userId]
          );
          return rows.map((r): ApiKeyPublic => {
            const k = mapApiKeyRow(r);
            return {
              id: k.id,
              userId: k.userId,
              name: k.name,
              keyPrefix: k.keyPrefix,
              scopes: k.scopes,
              expiresAt: k.expiresAt,
              lastUsedAt: k.lastUsedAt,
              revokedAt: k.revokedAt,
              createdAt: k.createdAt
            };
          });
        },
        catch: (cause) => new DatabaseError({ operation: "listApiKeysByUser", cause })
      }),

    touchApiKeyLastUsed: (id, nowIso) =>
      Effect.tryPromise({
        try: async () => {
          await executor.execute("UPDATE api_keys SET last_used_at = $1 WHERE id = $2", [nowIso, id]);
        },
        catch: (cause) => new DatabaseError({ operation: "touchApiKeyLastUsed", cause })
      }),

    revokeApiKey: (id, userId, nowIso) =>
      Effect.tryPromise({
        try: async () => {
          const res = await executor.execute(
            "UPDATE api_keys SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL",
            [nowIso, id, userId]
          );
          return res.rowCount > 0;
        },
        catch: (cause) => new DatabaseError({ operation: "revokeApiKey", cause })
      }),

    insertArtifactWithV1: (artifact, v1) =>
      Effect.tryPromise({
        try: async () => {
          await executor.withTransaction(async (tx) => {
            await tx.execute(
              `INSERT INTO artifacts (id, slug, owner_id, title, description, format, visibility, tags_json, latest_version, created_at, updated_at, deleted_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)`,
              [
                artifact.id,
                artifact.slug,
                artifact.ownerId,
                artifact.title,
                artifact.description,
                artifact.format,
                artifact.visibility,
                JSON.stringify(artifact.tags),
                artifact.latestVersion,
                artifact.createdAt,
                artifact.updatedAt
              ]
            );
            await tx.execute(
              `INSERT INTO artifact_versions (id, artifact_id, version_number, entry_file, manifest_json, dist_manifest_json, content_hash, total_bytes, storage_prefix, compile_status, compile_log, created_by, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
              [
                v1.id,
                v1.artifactId,
                v1.versionNumber,
                v1.entryFile,
                JSON.stringify(v1.manifest),
                JSON.stringify(v1.distManifest),
                v1.contentHash,
                v1.totalBytes,
                v1.storagePrefix,
                v1.compileStatus,
                v1.compileLog,
                v1.createdBy,
                v1.createdAt
              ]
            );
          });
        },
        catch: (cause) => {
          if (isUniqueConstraintError(cause)) {
            return new ConflictError({ message: `Slug "${artifact.slug}" is already taken` });
          }
          return new DatabaseError({ operation: "insertArtifactWithV1", cause });
        }
      }),

    findArtifactByIdOrSlug: (idOrSlug) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM artifacts WHERE (id = $1 OR slug = $2) AND deleted_at IS NULL",
            [idOrSlug, idOrSlug]
          );
          return rows[0] ? mapArtifactRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findArtifactByIdOrSlug", cause })
      }),

    listArtifacts: (filter) =>
      Effect.tryPromise({
        try: async () => {
          const clauses: string[] = ["deleted_at IS NULL"];
          const params: SqlParam[] = [];
          const nextParam = (v: SqlParam) => {
            params.push(v);
            return `$${params.length}`;
          };

          if (filter.ownerId) {
            if (filter.includePublic) {
              clauses.push(`(owner_id = ${nextParam(filter.ownerId)} OR visibility = 'public')`);
            } else {
              clauses.push(`owner_id = ${nextParam(filter.ownerId)}`);
            }
          }
          if (filter.format) {
            clauses.push(`format = ${nextParam(filter.format)}`);
          }
          if (filter.visibility) {
            clauses.push(`visibility = ${nextParam(filter.visibility)}`);
          }
          if (filter.query && filter.query.trim().length > 0) {
            const like = `%${filter.query.trim().toLowerCase()}%`;
            clauses.push(
              `(LOWER(title) LIKE ${nextParam(like)} OR LOWER(description) LIKE ${nextParam(like)} OR LOWER(slug) LIKE ${nextParam(like)})`
            );
          }

          const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
          const offset = Math.max(filter.offset ?? 0, 0);
          const sql = `SELECT * FROM artifacts WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT ${nextParam(limit)} OFFSET ${nextParam(offset)}`;
          const rows = await executor.query(sql, params);
          let items = rows.map(mapArtifactRow);
          if (filter.tag) {
            const targetTag = filter.tag.toLowerCase();
            items = items.filter((a) => a.tags.some((t) => t.toLowerCase() === targetTag));
          }
          return items;
        },
        catch: (cause) => new DatabaseError({ operation: "listArtifacts", cause })
      }),

    updateArtifact: (id, patch) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM artifacts WHERE id = $1 AND deleted_at IS NULL",
            [id]
          );
          if (!rows[0]) return null;
          const current = mapArtifactRow(rows[0]);
          const nextTitle = patch.title ?? current.title;
          const nextSlug = patch.slug ?? current.slug;
          const nextDesc = patch.description ?? current.description;
          const nextVis = patch.visibility ?? current.visibility;
          const nextTags = patch.tags ?? current.tags;

          await executor.execute(
            `UPDATE artifacts SET title = $1, slug = $2, description = $3, visibility = $4, tags_json = $5, updated_at = $6
             WHERE id = $7 AND deleted_at IS NULL`,
            [nextTitle, nextSlug, nextDesc, nextVis, JSON.stringify(nextTags), patch.updatedAt, id]
          );
          return {
            ...current,
            title: nextTitle,
            slug: nextSlug,
            description: nextDesc,
            visibility: nextVis,
            tags: nextTags,
            updatedAt: patch.updatedAt
          };
        },
        catch: (cause) => {
          if (isUniqueConstraintError(cause)) {
            return new ConflictError({ message: "Slug already in use" });
          }
          return new DatabaseError({ operation: "updateArtifact", cause });
        }
      }),

    softDeleteArtifact: (id, nowIso) =>
      Effect.tryPromise({
        try: async () => {
          const res = await executor.execute(
            "UPDATE artifacts SET deleted_at = $1, updated_at = $2 WHERE id = $3 AND deleted_at IS NULL",
            [nowIso, nowIso, id]
          );
          return res.rowCount > 0;
        },
        catch: (cause) => new DatabaseError({ operation: "softDeleteArtifact", cause })
      }),

    commitNextVersion: (version, artifactPatch) =>
      Effect.tryPromise({
        try: async () => {
          return await executor.withTransaction(async (tx) => {
            const rows = await tx.query(
              "SELECT * FROM artifacts WHERE id = $1 AND deleted_at IS NULL",
              [version.artifactId]
            );
            if (!rows[0]) {
              throw new NotFoundError({ resource: "artifact", id: version.artifactId });
            }
            const current = mapArtifactRow(rows[0]);
            if (version.versionNumber !== current.latestVersion + 1) {
              throw new ConflictError({
                message: `Concurrent version conflict: expected ${current.latestVersion + 1}, got ${version.versionNumber}`
              });
            }

            // Enforces UNIQUE(artifact_id, version_number) atomically
            await tx.execute(
              `INSERT INTO artifact_versions (id, artifact_id, version_number, entry_file, manifest_json, dist_manifest_json, content_hash, total_bytes, storage_prefix, compile_status, compile_log, created_by, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
              [
                version.id,
                version.artifactId,
                version.versionNumber,
                version.entryFile,
                JSON.stringify(version.manifest),
                JSON.stringify(version.distManifest),
                version.contentHash,
                version.totalBytes,
                version.storagePrefix,
                version.compileStatus,
                version.compileLog,
                version.createdBy,
                version.createdAt
              ]
            );

            const nextTitle = artifactPatch.title ?? current.title;
            const nextDesc = artifactPatch.description ?? current.description;
            const nextVis = artifactPatch.visibility ?? current.visibility;
            const nextTags = artifactPatch.tags ?? current.tags;

            const updated = await tx.execute(
              `UPDATE artifacts
               SET latest_version = $1, title = $2, description = $3, visibility = $4, tags_json = $5, updated_at = $6
               WHERE id = $7 AND latest_version = $8 AND deleted_at IS NULL`,
              [
                version.versionNumber,
                nextTitle,
                nextDesc,
                nextVis,
                JSON.stringify(nextTags),
                artifactPatch.updatedAt,
                current.id,
                current.latestVersion
              ]
            );
            if (updated.rowCount !== 1) {
              throw new ConflictError({ message: "Concurrent version update conflict" });
            }

            return {
              ...current,
              latestVersion: version.versionNumber,
              title: nextTitle,
              description: nextDesc,
              visibility: nextVis,
              tags: nextTags,
              updatedAt: artifactPatch.updatedAt
            };
          });
        },
        catch: (cause) => {
          if (cause instanceof NotFoundError) return cause;
          if (cause instanceof ConflictError) return cause;
          if (isUniqueConstraintError(cause)) {
            return new ConflictError({ message: "Concurrent version number conflict" });
          }
          return new DatabaseError({ operation: "commitNextVersion", cause });
        }
      }),

    listVersions: (artifactId) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM artifact_versions WHERE artifact_id = $1 ORDER BY version_number DESC",
            [artifactId]
          );
          return rows.map(mapVersionRow);
        },
        catch: (cause) => new DatabaseError({ operation: "listVersions", cause })
      }),

    findVersion: (artifactId, versionNumber) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM artifact_versions WHERE artifact_id = $1 AND version_number = $2",
            [artifactId, versionNumber]
          );
          return rows[0] ? mapVersionRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findVersion", cause })
      }),

    insertShareLink: (share) =>
      Effect.tryPromise({
        try: async () => {
          await executor.execute(
            `INSERT INTO share_links (id, artifact_id, pinned_version, token, label, passcode_hash, expires_at, view_count, revoked_at, created_by, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              share.id,
              share.artifactId,
              share.pinnedVersion,
              share.token,
              share.label,
              share.passcodeHash,
              share.expiresAt,
              share.viewCount,
              share.revokedAt,
              share.createdBy,
              share.createdAt
            ]
          );
          return share;
        },
        catch: (cause) => new DatabaseError({ operation: "insertShareLink", cause })
      }),

    findShareByToken: (token) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query("SELECT * FROM share_links WHERE token = $1", [token]);
          return rows[0] ? mapShareRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findShareByToken", cause })
      }),

    findShareById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query("SELECT * FROM share_links WHERE id = $1", [id]);
          return rows[0] ? mapShareRow(rows[0]) : null;
        },
        catch: (cause) => new DatabaseError({ operation: "findShareById", cause })
      }),

    listSharesByArtifact: (artifactId) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await executor.query(
            "SELECT * FROM share_links WHERE artifact_id = $1 ORDER BY created_at DESC",
            [artifactId]
          );
          return rows.map((r): ShareLink => {
            const s = mapShareRow(r);
            return {
              id: s.id,
              artifactId: s.artifactId,
              pinnedVersion: s.pinnedVersion,
              token: s.token,
              label: s.label,
              hasPasscode: s.hasPasscode,
              expiresAt: s.expiresAt,
              viewCount: s.viewCount,
              revokedAt: s.revokedAt,
              createdBy: s.createdBy,
              createdAt: s.createdAt
            };
          });
        },
        catch: (cause) => new DatabaseError({ operation: "listSharesByArtifact", cause })
      }),

    revokeShareLink: (artifactId, shareId, nowIso) =>
      Effect.tryPromise({
        try: async () => {
          const res = await executor.execute(
            "UPDATE share_links SET revoked_at = $1 WHERE id = $2 AND artifact_id = $3 AND revoked_at IS NULL",
            [nowIso, shareId, artifactId]
          );
          return res.rowCount > 0;
        },
        catch: (cause) => new DatabaseError({ operation: "revokeShareLink", cause })
      }),

    incrementShareViewCount: (id) =>
      Effect.tryPromise({
        try: async () => {
          await executor.execute(
            "UPDATE share_links SET view_count = view_count + 1 WHERE id = $1",
            [id]
          );
        },
        catch: (cause) => new DatabaseError({ operation: "incrementShareViewCount", cause })
      })
  };
}

export const SqliteReposLive = (dbPath: string) =>
  Layer.scoped(
    DatabaseRepos,
    Effect.acquireRelease(
      Effect.sync(() => makeSqliteExecutor(dbPath)),
      (exec) => Effect.promise(() => exec.close())
    ).pipe(Effect.map(makeSqlDatabaseRepos))
  );

export const PostgresReposLive = (connectionString: string) =>
  Layer.scoped(
    DatabaseRepos,
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => makePostgresExecutor(connectionString),
        catch: (cause) => new DatabaseError({ operation: "connectPostgres", cause })
      }),
      (exec) => Effect.promise(() => exec.close())
    ).pipe(Effect.map(makeSqlDatabaseRepos))
  );
