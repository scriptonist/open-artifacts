import { Context, Effect } from "effect";
import type {
  ApiKeyId,
  ApiKeyPublic,
  ApiKeyScope,
  Artifact,
  ArtifactFormat,
  ArtifactId,
  ArtifactVersion,
  ArtifactVisibility,
  AuthProviderKind,
  BundleFileInput,
  CompileError,
  ConflictError,
  DatabaseError,
  ManifestFileEntry,
  NotFoundError,
  OidcError,
  PayloadTooLargeError,
  SafeRelativePath,
  ShareId,
  ShareLink,
  ShareToken,
  SignedPreviewToken,
  Slug,
  StorageError,
  UnauthorizedError,
  UserId,
  UserPublic,
  UserRole,
  ValidationError,
  VersionId,
  VersionNumber
} from "@open-artifacts/domain";

// ==================== RUNTIME CONFIG SERVICE ====================

export interface RegistryConfigShape {
  readonly publicBaseUrl: string;
  readonly previewOrigin: string | null;
  readonly maxUploadBytes: number;
  readonly maxFilesPerBundle: number;
  readonly previewTokenTtlSeconds: number;
}

export class RegistryConfig extends Context.Tag("@open-artifacts/RegistryConfig")<
  RegistryConfig,
  RegistryConfigShape
>() {}

// ==================== OBJECT STORAGE ABSTRACTION (S3 / FS / ETC) ====================

export interface StoredObject {
  readonly data: Uint8Array;
  readonly contentType: string;
}

export interface ArtifactStoreShape {
  readonly putObject: (
    key: string,
    data: Uint8Array,
    contentType: string
  ) => Effect.Effect<void, StorageError>;
  readonly getObject: (
    key: string
  ) => Effect.Effect<StoredObject, StorageError | NotFoundError>;
  readonly headObject: (
    key: string
  ) => Effect.Effect<{ readonly bytes: number; readonly contentType: string } | null, StorageError>;
  readonly listKeys: (prefix: string) => Effect.Effect<ReadonlyArray<string>, StorageError>;
  readonly deletePrefix: (prefix: string) => Effect.Effect<void, StorageError>;
  readonly healthCheck: () => Effect.Effect<void, StorageError>;
}

export class ArtifactStore extends Context.Tag("@open-artifacts/ArtifactStore")<
  ArtifactStore,
  ArtifactStoreShape
>() {}

// ==================== COMPILER ABSTRACTION ====================

export interface PreparedFile {
  readonly path: SafeRelativePath;
  readonly data: Uint8Array;
  readonly contentType: string;
  readonly sha256: string;
}

export interface CompiledBundle {
  readonly entryFile: SafeRelativePath;
  readonly sourceFiles: ReadonlyArray<PreparedFile>;
  readonly distFiles: ReadonlyArray<PreparedFile>;
  readonly manifest: ReadonlyArray<ManifestFileEntry>;
  readonly distManifest: ReadonlyArray<ManifestFileEntry>;
  readonly contentHash: string;
  readonly totalBytes: number;
  readonly compileLog: string | null;
}

export interface ArtifactCompilerShape {
  readonly compile: (input: {
    readonly format: ArtifactFormat;
    readonly files: ReadonlyArray<BundleFileInput>;
    readonly entryFile?: string;
    readonly title?: string;
  }) => Effect.Effect<CompiledBundle, ValidationError | CompileError | PayloadTooLargeError>;
}

export class ArtifactCompiler extends Context.Tag("@open-artifacts/ArtifactCompiler")<
  ArtifactCompiler,
  ArtifactCompilerShape
>() {}

// ==================== REPOSITORY ABSTRACTIONS (SQL: PG / SQLITE) ====================

export interface UserInternal extends UserPublic {
  readonly externalSub: string | null;
  readonly passwordHash: string | null;
}

export interface ApiKeyInternal extends ApiKeyPublic {
  readonly keyHash: string;
}

export interface ShareLinkInternal extends ShareLink {
  readonly passcodeHash: string | null;
}

export interface ListArtifactsFilter {
  readonly ownerId?: UserId;
  readonly includePublic?: boolean;
  readonly query?: string;
  readonly format?: ArtifactFormat;
  readonly visibility?: ArtifactVisibility;
  readonly tag?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface DatabaseReposShape {
  readonly healthCheck: () => Effect.Effect<void, DatabaseError>;

  // Users
  readonly findUserById: (id: UserId) => Effect.Effect<UserInternal | null, DatabaseError>;
  readonly findUserByEmail: (email: string) => Effect.Effect<UserInternal | null, DatabaseError>;
  readonly findUserByExternalSub: (
    provider: AuthProviderKind,
    sub: string
  ) => Effect.Effect<UserInternal | null, DatabaseError>;
  readonly countUsers: () => Effect.Effect<number, DatabaseError>;
  readonly insertUser: (user: UserInternal) => Effect.Effect<UserInternal, DatabaseError | ConflictError>;

  // API Keys
  readonly insertApiKey: (key: ApiKeyInternal) => Effect.Effect<ApiKeyInternal, DatabaseError>;
  readonly findApiKeyByHash: (keyHash: string) => Effect.Effect<ApiKeyInternal | null, DatabaseError>;
  readonly listApiKeysByUser: (userId: UserId) => Effect.Effect<ReadonlyArray<ApiKeyPublic>, DatabaseError>;
  readonly touchApiKeyLastUsed: (id: ApiKeyId, nowIso: string) => Effect.Effect<void, DatabaseError>;
  readonly revokeApiKey: (id: ApiKeyId, userId: UserId, nowIso: string) => Effect.Effect<boolean, DatabaseError>;

  // Artifacts & Versions
  readonly insertArtifactWithV1: (
    artifact: Artifact,
    v1: ArtifactVersion
  ) => Effect.Effect<void, DatabaseError | ConflictError>;
  readonly findArtifactByIdOrSlug: (
    idOrSlug: string
  ) => Effect.Effect<Artifact | null, DatabaseError>;
  readonly listArtifacts: (
    filter: ListArtifactsFilter
  ) => Effect.Effect<ReadonlyArray<Artifact>, DatabaseError>;
  readonly updateArtifact: (
    id: ArtifactId,
    patch: {
      readonly title?: string;
      readonly slug?: Slug;
      readonly description?: string;
      readonly visibility?: ArtifactVisibility;
      readonly tags?: ReadonlyArray<string>;
      readonly updatedAt: string;
    }
  ) => Effect.Effect<Artifact | null, DatabaseError | ConflictError>;
  readonly softDeleteArtifact: (id: ArtifactId, nowIso: string) => Effect.Effect<boolean, DatabaseError>;

  /**
   * Atomically commits the next version (expectedVersion == latest_version + 1)
   * enforcing UNIQUE(artifact_id, version_number) per publish_protocol.qnt.
   */
  readonly commitNextVersion: (
    version: ArtifactVersion,
    artifactPatch: {
      readonly title?: string;
      readonly description?: string;
      readonly visibility?: ArtifactVisibility;
      readonly tags?: ReadonlyArray<string>;
      readonly updatedAt: string;
    }
  ) => Effect.Effect<Artifact, DatabaseError | ConflictError | NotFoundError>;
  readonly listVersions: (
    artifactId: ArtifactId
  ) => Effect.Effect<ReadonlyArray<ArtifactVersion>, DatabaseError>;
  readonly findVersion: (
    artifactId: ArtifactId,
    versionNumber: VersionNumber
  ) => Effect.Effect<ArtifactVersion | null, DatabaseError>;

  // Share Links
  readonly insertShareLink: (share: ShareLinkInternal) => Effect.Effect<ShareLinkInternal, DatabaseError>;
  readonly findShareByToken: (token: ShareToken) => Effect.Effect<ShareLinkInternal | null, DatabaseError>;
  readonly findShareById: (id: ShareId) => Effect.Effect<ShareLinkInternal | null, DatabaseError>;
  readonly listSharesByArtifact: (
    artifactId: ArtifactId
  ) => Effect.Effect<ReadonlyArray<ShareLink>, DatabaseError>;
  readonly revokeShareLink: (
    artifactId: ArtifactId,
    shareId: ShareId,
    nowIso: string
  ) => Effect.Effect<boolean, DatabaseError>;
  readonly incrementShareViewCount: (id: ShareId) => Effect.Effect<void, DatabaseError>;
}

export class DatabaseRepos extends Context.Tag("@open-artifacts/DatabaseRepos")<
  DatabaseRepos,
  DatabaseReposShape
>() {}

// ==================== AUTH & CRYPTO ABSTRACTION ====================

export interface SessionClaims {
  readonly userId: UserId;
  readonly email: string;
  readonly role: UserRole;
  readonly exp: number; // unix seconds
}

export interface PreviewTokenClaims {
  readonly artifactId: ArtifactId;
  readonly versionNumber: VersionNumber;
  readonly shareId?: ShareId;
  readonly exp: number; // unix seconds
}

export interface OidcUserInfo {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
}

export interface AuthServiceShape {
  readonly hashSecret: (plaintext: string) => Effect.Effect<string>;
  readonly verifySecret: (plaintext: string, storedHash: string) => Effect.Effect<boolean>;
  readonly generateApiKey: () => Effect.Effect<{
    readonly plaintext: string;
    readonly prefix: string;
    readonly hash: string;
  }>;
  readonly hashApiKey: (plaintext: string) => string;
  readonly generateToken: (bytes?: number) => string;
  readonly signSessionCookie: (claims: SessionClaims) => string;
  readonly verifySessionCookie: (
    cookie: string,
    nowMs: number
  ) => Effect.Effect<SessionClaims, UnauthorizedError>;
  readonly signShareUnlockCookie: (shareToken: string, nowMs: number) => string;
  readonly verifyShareUnlockCookie: (
    shareToken: string,
    cookie: string,
    nowMs: number
  ) => boolean;
  readonly signPreviewToken: (claims: PreviewTokenClaims) => SignedPreviewToken;
  readonly verifyPreviewToken: (
    token: string,
    nowMs: number
  ) => Effect.Effect<PreviewTokenClaims, UnauthorizedError>;
  readonly isOidcEnabled: () => boolean;
  readonly createOidcAuthorizationUrl: (input: {
    readonly redirectUri: string;
    readonly state: string;
    readonly codeVerifier: string;
  }) => Effect.Effect<string, OidcError>;
  readonly exchangeOidcCode: (input: {
    readonly code: string;
    readonly redirectUri: string;
    readonly codeVerifier: string;
  }) => Effect.Effect<OidcUserInfo, OidcError>;
}

export class AuthService extends Context.Tag("@open-artifacts/AuthService")<
  AuthService,
  AuthServiceShape
>() {}
