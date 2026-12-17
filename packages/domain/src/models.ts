import { Schema } from "effect";
import {
  ApiKeyId,
  ArtifactId,
  SafeRelativePath,
  ShareId,
  ShareToken,
  SignedPreviewToken,
  Slug,
  UserId,
  VersionId,
  VersionNumber
} from "./ids.js";

export const ArtifactFormat = Schema.Literal("html", "react", "markdown", "svg", "mermaid");
export type ArtifactFormat = typeof ArtifactFormat.Type;

export const ArtifactVisibility = Schema.Literal("private", "unlisted", "public");
export type ArtifactVisibility = typeof ArtifactVisibility.Type;

export const ApiKeyScope = Schema.Literal(
  "artifacts:read",
  "artifacts:write",
  "artifacts:delete",
  "shares:write"
);
export type ApiKeyScope = typeof ApiKeyScope.Type;

export const UserRole = Schema.Literal("owner", "member");
export type UserRole = typeof UserRole.Type;

export const AuthProviderKind = Schema.Literal("local", "oidc");
export type AuthProviderKind = typeof AuthProviderKind.Type;

export const CompileStatus = Schema.Literal("ready", "failed");
export type CompileStatus = typeof CompileStatus.Type;

export const BundleFileInput = Schema.Struct({
  path: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(512)),
  content: Schema.String,
  encoding: Schema.optional(Schema.Literal("utf8", "base64")),
  contentType: Schema.optional(Schema.String)
});
export type BundleFileInput = typeof BundleFileInput.Type;

export const ManifestFileEntry = Schema.Struct({
  path: SafeRelativePath,
  bytes: Schema.Int.pipe(Schema.greaterThanOrEqualTo(0)),
  sha256: Schema.String,
  contentType: Schema.String
});
export type ManifestFileEntry = typeof ManifestFileEntry.Type;

export const Artifact = Schema.Struct({
  id: ArtifactId,
  slug: Slug,
  ownerId: UserId,
  title: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(200)),
  description: Schema.String.pipe(Schema.maxLength(2000)),
  format: ArtifactFormat,
  visibility: ArtifactVisibility,
  tags: Schema.Array(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(40))),
  latestVersion: VersionNumber,
  createdAt: Schema.String,
  updatedAt: Schema.String
});
export type Artifact = typeof Artifact.Type;

export const ArtifactVersion = Schema.Struct({
  id: VersionId,
  artifactId: ArtifactId,
  versionNumber: VersionNumber,
  entryFile: SafeRelativePath,
  manifest: Schema.Array(ManifestFileEntry),
  distManifest: Schema.Array(ManifestFileEntry),
  contentHash: Schema.String,
  totalBytes: Schema.Int.pipe(Schema.greaterThanOrEqualTo(0)),
  storagePrefix: Schema.String,
  compileStatus: CompileStatus,
  compileLog: Schema.NullOr(Schema.String),
  createdBy: UserId,
  createdAt: Schema.String
});
export type ArtifactVersion = typeof ArtifactVersion.Type;

export const ShareLink = Schema.Struct({
  id: ShareId,
  artifactId: ArtifactId,
  pinnedVersion: Schema.NullOr(VersionNumber),
  token: ShareToken,
  label: Schema.String,
  hasPasscode: Schema.Boolean,
  expiresAt: Schema.NullOr(Schema.String),
  viewCount: Schema.Int.pipe(Schema.greaterThanOrEqualTo(0)),
  revokedAt: Schema.NullOr(Schema.String),
  createdBy: UserId,
  createdAt: Schema.String
});
export type ShareLink = typeof ShareLink.Type;

export const ApiKeyPublic = Schema.Struct({
  id: ApiKeyId,
  userId: UserId,
  name: Schema.String,
  keyPrefix: Schema.String,
  scopes: Schema.Array(ApiKeyScope),
  expiresAt: Schema.NullOr(Schema.String),
  lastUsedAt: Schema.NullOr(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String
});
export type ApiKeyPublic = typeof ApiKeyPublic.Type;

export const UserPublic = Schema.Struct({
  id: UserId,
  email: Schema.String,
  displayName: Schema.String,
  role: UserRole,
  authProvider: AuthProviderKind,
  createdAt: Schema.String
});
export type UserPublic = typeof UserPublic.Type;

export interface AuthPrincipal {
  readonly kind: "session" | "api_key";
  readonly userId: UserId;
  readonly email: string;
  readonly role: UserRole;
  readonly scopes: ReadonlySet<ApiKeyScope>;
  readonly apiKeyId?: ApiKeyId;
}

// ==================== API DTO SCHEMAS ====================

export const CreateArtifactRequest = Schema.Struct({
  title: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(200)),
  slug: Schema.optional(Slug),
  description: Schema.optional(Schema.String.pipe(Schema.maxLength(2000))),
  format: ArtifactFormat,
  visibility: Schema.optional(ArtifactVisibility),
  tags: Schema.optional(Schema.Array(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(40)))),
  entryFile: Schema.optional(Schema.String),
  files: Schema.Array(BundleFileInput).pipe(Schema.minItems(1), Schema.maxItems(200)),
  share: Schema.optional(
    Schema.Struct({
      label: Schema.optional(Schema.String.pipe(Schema.maxLength(120))),
      passcode: Schema.optional(Schema.String.pipe(Schema.minLength(4), Schema.maxLength(128))),
      expiresAt: Schema.optional(Schema.String),
      pinVersion: Schema.optional(Schema.Boolean)
    })
  )
});
export type CreateArtifactRequest = typeof CreateArtifactRequest.Type;

export const PublishVersionRequest = Schema.Struct({
  title: Schema.optional(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(200))),
  description: Schema.optional(Schema.String.pipe(Schema.maxLength(2000))),
  visibility: Schema.optional(ArtifactVisibility),
  tags: Schema.optional(Schema.Array(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(40)))),
  entryFile: Schema.optional(Schema.String),
  files: Schema.Array(BundleFileInput).pipe(Schema.minItems(1), Schema.maxItems(200))
});
export type PublishVersionRequest = typeof PublishVersionRequest.Type;

export const UpdateArtifactRequest = Schema.Struct({
  title: Schema.optional(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(200))),
  slug: Schema.optional(Slug),
  description: Schema.optional(Schema.String.pipe(Schema.maxLength(2000))),
  visibility: Schema.optional(ArtifactVisibility),
  tags: Schema.optional(Schema.Array(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(40))))
});
export type UpdateArtifactRequest = typeof UpdateArtifactRequest.Type;

export const CreateShareRequest = Schema.Struct({
  label: Schema.optional(Schema.String.pipe(Schema.maxLength(120))),
  pinnedVersion: Schema.optional(VersionNumber),
  passcode: Schema.optional(Schema.String.pipe(Schema.minLength(4), Schema.maxLength(128))),
  expiresAt: Schema.optional(Schema.String)
});
export type CreateShareRequest = typeof CreateShareRequest.Type;

export const UnlockShareRequest = Schema.Struct({
  passcode: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128))
});
export type UnlockShareRequest = typeof UnlockShareRequest.Type;

export const MintApiKeyRequest = Schema.Struct({
  name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(100)),
  scopes: Schema.Array(ApiKeyScope).pipe(Schema.minItems(1)),
  expiresAt: Schema.optional(Schema.String)
});
export type MintApiKeyRequest = typeof MintApiKeyRequest.Type;

export const LoginRequest = Schema.Struct({
  email: Schema.String.pipe(Schema.minLength(3)),
  password: Schema.String.pipe(Schema.minLength(1))
});
export type LoginRequest = typeof LoginRequest.Type;

export const CreateArtifactResponse = Schema.Struct({
  artifact: Artifact,
  version: ArtifactVersion,
  shareLink: Schema.NullOr(ShareLink),
  viewUrl: Schema.String,
  shareUrl: Schema.NullOr(Schema.String),
  previewUrl: Schema.String
});
export type CreateArtifactResponse = typeof CreateArtifactResponse.Type;

export const ArtifactDetailResponse = Schema.Struct({
  artifact: Artifact,
  versions: Schema.Array(ArtifactVersion),
  activeVersion: ArtifactVersion,
  previewToken: SignedPreviewToken,
  previewUrl: Schema.String,
  viewUrl: Schema.String
});
export type ArtifactDetailResponse = typeof ArtifactDetailResponse.Type;

export const ResolveShareResponse = Schema.Struct({
  status: Schema.Literal("unlocked", "locked"),
  share: ShareLink,
  artifact: Schema.NullOr(Artifact),
  versions: Schema.Array(ArtifactVersion),
  activeVersion: Schema.NullOr(ArtifactVersion),
  previewToken: Schema.NullOr(SignedPreviewToken),
  previewUrl: Schema.NullOr(Schema.String)
});
export type ResolveShareResponse = typeof ResolveShareResponse.Type;

export const MintApiKeyResponse = Schema.Struct({
  apiKey: ApiKeyPublic,
  plaintextKey: Schema.String
});
export type MintApiKeyResponse = typeof MintApiKeyResponse.Type;

export const SourceFileView = Schema.Struct({
  path: SafeRelativePath,
  contentType: Schema.String,
  bytes: Schema.Int,
  content: Schema.NullOr(Schema.String),
  isBinary: Schema.Boolean
});
export type SourceFileView = typeof SourceFileView.Type;

export const VersionFilesResponse = Schema.Struct({
  artifactId: ArtifactId,
  versionNumber: VersionNumber,
  entryFile: SafeRelativePath,
  files: Schema.Array(SourceFileView)
});
export type VersionFilesResponse = typeof VersionFilesResponse.Type;
