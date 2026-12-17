import { Clock, Context, Effect, Layer, Schema } from "effect";
import { zipSync } from "fflate";
import {
  ApiKeyId,
  type ApiKeyPublic,
  type ApiKeyScope,
  type Artifact,
  type ArtifactDetailResponse,
  ArtifactId,
  type ArtifactVersion,
  type AuthPrincipal,
  type CreateArtifactRequest,
  type CreateArtifactResponse,
  type CreateShareRequest,
  type DomainError,
  ForbiddenError,
  type MintApiKeyRequest,
  type MintApiKeyResponse,
  NotFoundError,
  type PublishVersionRequest,
  type ResolveShareResponse,
  ShareExpiredError,
  ShareId,
  type ShareLink,
  ShareToken,
  type SignedPreviewToken,
  type SourceFileView,
  UnauthorizedError,
  type UpdateArtifactRequest,
  UserId,
  type UserPublic,
  ValidationError,
  type VersionFilesResponse,
  VersionId,
  VersionNumber,
  normalizeSafeRelativePath,
  toSlug
} from "@open-artifacts/domain";
import {
  ArtifactCompiler,
  ArtifactStore,
  AuthService,
  type CompiledBundle,
  DatabaseRepos,
  type ListArtifactsFilter,
  RegistryConfig,
  type ShareLinkInternal
} from "./services.js";

const ALL_SCOPES: ReadonlyArray<ApiKeyScope> = [
  "artifacts:read",
  "artifacts:write",
  "artifacts:delete",
  "shares:write"
];

function isTextContentType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType.includes("json") ||
    contentType.includes("javascript") ||
    contentType.includes("typescript") ||
    contentType.includes("xml") ||
    contentType.includes("svg")
  );
}

function stripShareInternal(s: ShareLinkInternal): ShareLink {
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
}

function requireScope(
  principal: AuthPrincipal,
  scope: ApiKeyScope
): Effect.Effect<void, ForbiddenError> {
  if (principal.kind === "session" || principal.scopes.has(scope)) {
    return Effect.void;
  }
  return Effect.fail(
    new ForbiddenError({ message: `API key missing required scope: ${scope}` })
  );
}

function requireOwnerOrMember(
  principal: AuthPrincipal,
  artifact: Artifact
): Effect.Effect<void, ForbiddenError> {
  if (principal.role === "owner" || artifact.ownerId === principal.userId) {
    return Effect.void;
  }
  return Effect.fail(new ForbiddenError({ message: "Not authorized to modify this artifact" }));
}

export interface ArtifactServiceShape {
  readonly healthCheck: () => Effect.Effect<{ readonly status: "ok" }, DomainError>;

  // Auth & API Keys
  readonly bootstrapOwner: (email: string, password: string, displayName?: string) => Effect.Effect<UserPublic, DomainError>;
  readonly loginLocal: (email: string, password: string) => Effect.Effect<{ readonly user: UserPublic; readonly sessionCookie: string }, DomainError>;
  readonly loginOrProvisionOidcUser: (info: { readonly sub: string; readonly email: string; readonly name: string }) => Effect.Effect<{ readonly user: UserPublic; readonly sessionCookie: string }, DomainError>;
  readonly authenticateBearerKey: (plaintextKey: string) => Effect.Effect<AuthPrincipal, DomainError>;
  readonly authenticateSession: (cookie: string) => Effect.Effect<AuthPrincipal, DomainError>;
  readonly mintApiKey: (principal: AuthPrincipal, input: MintApiKeyRequest) => Effect.Effect<MintApiKeyResponse, DomainError>;
  readonly listApiKeys: (principal: AuthPrincipal) => Effect.Effect<ReadonlyArray<ApiKeyPublic>, DomainError>;
  readonly revokeApiKey: (principal: AuthPrincipal, keyId: ApiKeyId) => Effect.Effect<void, DomainError>;

  // Artifacts & Versions
  readonly createArtifact: (principal: AuthPrincipal, input: CreateArtifactRequest) => Effect.Effect<CreateArtifactResponse, DomainError>;
  readonly publishVersion: (principal: AuthPrincipal, idOrSlug: string, input: PublishVersionRequest) => Effect.Effect<CreateArtifactResponse, DomainError>;
  readonly listArtifacts: (principal: AuthPrincipal | null, filter: ListArtifactsFilter) => Effect.Effect<ReadonlyArray<Artifact>, DomainError>;
  readonly getArtifactDetail: (
    principal: AuthPrincipal | null,
    idOrSlug: string,
    requestedVersion?: number
  ) => Effect.Effect<ArtifactDetailResponse, DomainError>;
  readonly updateArtifact: (
    principal: AuthPrincipal,
    idOrSlug: string,
    input: UpdateArtifactRequest
  ) => Effect.Effect<Artifact, DomainError>;
  readonly deleteArtifact: (principal: AuthPrincipal, idOrSlug: string) => Effect.Effect<void, DomainError>;
  readonly getVersionFiles: (
    access: { readonly principal: AuthPrincipal | null; readonly shareToken?: string; readonly shareUnlockCookie?: string },
    idOrSlug: string,
    versionNumber: number
  ) => Effect.Effect<VersionFilesResponse, DomainError>;
  readonly downloadVersionZip: (
    access: { readonly principal: AuthPrincipal | null; readonly shareToken?: string; readonly shareUnlockCookie?: string },
    idOrSlug: string,
    versionNumber: number
  ) => Effect.Effect<{ readonly filename: string; readonly data: Uint8Array }, DomainError>;

  // Shares
  readonly createShareLink: (
    principal: AuthPrincipal,
    idOrSlug: string,
    input: CreateShareRequest
  ) => Effect.Effect<{ readonly share: ShareLink; readonly shareUrl: string }, DomainError>;
  readonly listShareLinks: (
    principal: AuthPrincipal,
    idOrSlug: string
  ) => Effect.Effect<ReadonlyArray<ShareLink>, DomainError>;
  readonly revokeShareLink: (
    principal: AuthPrincipal,
    idOrSlug: string,
    shareId: ShareId
  ) => Effect.Effect<void, DomainError>;
  readonly unlockShareLink: (
    token: string,
    passcode: string
  ) => Effect.Effect<{ readonly unlockCookie: string }, DomainError>;
  readonly resolveShareLink: (
    token: string,
    unlockCookie?: string
  ) => Effect.Effect<ResolveShareResponse, DomainError>;

  // Preview Gateway
  readonly readPreviewAsset: (
    signedToken: string,
    relativeAssetPath: string
  ) => Effect.Effect<{
    readonly data: Uint8Array;
    readonly contentType: string;
    readonly etag: string;
    readonly format: Artifact["format"];
  }, DomainError>;
}

export class ArtifactService extends Context.Tag("@open-artifacts/ArtifactService")<
  ArtifactService,
  ArtifactServiceShape
>() {}

export const ArtifactServiceLive = Layer.effect(
  ArtifactService,
  Effect.gen(function* () {
    const config = yield* RegistryConfig;
    const store = yield* ArtifactStore;
    const compiler = yield* ArtifactCompiler;
    const repos = yield* DatabaseRepos;
    const auth = yield* AuthService;

    const previewBase = () =>
      (config.previewOrigin ?? config.publicBaseUrl).replace(/\/+$/, "");

    const publicBase = () => config.publicBaseUrl.replace(/\/+$/, "");

    const buildPreviewUrl = (token: SignedPreviewToken, entryFile: string) =>
      `${previewBase()}/preview/${encodeURIComponent(token)}/${entryFile}`;

    const uploadCompiledBundle = (
      artifactId: ArtifactId,
      versionNumber: number,
      compiled: CompiledBundle
    ) =>
      Effect.gen(function* () {
        const nonce = auth.generateToken(6);
        const prefix = `artifacts/${artifactId}/v${versionNumber}-${nonce}`;

        for (const f of compiled.sourceFiles) {
          yield* store.putObject(`${prefix}/src/${f.path}`, f.data, f.contentType);
        }
        for (const f of compiled.distFiles) {
          yield* store.putObject(`${prefix}/dist/${f.path}`, f.data, f.contentType);
        }
        return prefix;
      });

    const authorizeVersionRead = (
      access: {
        readonly principal: AuthPrincipal | null;
        readonly shareToken?: string;
        readonly shareUnlockCookie?: string;
      },
      artifact: Artifact,
      requestedVersion: number
    ): Effect.Effect<void, DomainError> =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;

        // 1. Authenticated principal (owner/team or API key with artifacts:read)
        if (access.principal) {
          yield* requireScope(access.principal, "artifacts:read");
          if (
            access.principal.role === "owner" ||
            artifact.ownerId === access.principal.userId ||
            artifact.visibility === "public"
          ) {
            return;
          }
          // Members of the same self-hosted instance can read team artifacts
          if (access.principal.role === "member") {
            return;
          }
        }

        // 2. Public artifact
        if (artifact.visibility === "public") {
          return;
        }

        // 3. Active, unlocked share link
        if (access.shareToken) {
          const share = yield* repos.findShareByToken(Schema.decodeSync(ShareToken)(access.shareToken));
          if (!share || share.artifactId !== artifact.id || share.revokedAt !== null) {
            return yield* Effect.fail(new NotFoundError({ resource: "share", id: access.shareToken }));
          }
          if (share.expiresAt !== null && nowMs >= Date.parse(share.expiresAt)) {
            return yield* Effect.fail(
              new ShareExpiredError({ shareToken: access.shareToken, message: "Share link expired" })
            );
          }
          if (share.pinnedVersion !== null && share.pinnedVersion !== requestedVersion) {
            return yield* Effect.fail(
              new ForbiddenError({ message: "Share link is pinned to a different version" })
            );
          }
          if (share.passcodeHash !== null) {
            const ok =
              access.shareUnlockCookie !== undefined &&
              auth.verifyShareUnlockCookie(share.token, access.shareUnlockCookie, nowMs);
            if (!ok) {
              return yield* Effect.fail(
                new UnauthorizedError({ message: "Passcode required to view this share" })
              );
            }
          }
          return;
        }

        return yield* Effect.fail(new UnauthorizedError({ message: "Authentication required" }));
      });

    const service: ArtifactServiceShape = {
      healthCheck: () =>
        Effect.gen(function* () {
          yield* repos.healthCheck();
          yield* store.healthCheck();
          return { status: "ok" as const };
        }),

      bootstrapOwner: (email, password, displayName) =>
        Effect.gen(function* () {
          const normalized = email.trim().toLowerCase();
          const existing = yield* repos.findUserByEmail(normalized);
          if (existing) {
            return {
              id: existing.id,
              email: existing.email,
              displayName: existing.displayName,
              role: existing.role,
              authProvider: existing.authProvider,
              createdAt: existing.createdAt
            };
          }
          const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
          const passwordHash = yield* auth.hashSecret(password);
          const id = Schema.decodeSync(UserId)(`usr_${auth.generateToken(10)}`);
          const inserted = yield* repos.insertUser({
            id,
            email: normalized,
            displayName: displayName ?? normalized.split("@")[0] ?? "Owner",
            role: "owner",
            authProvider: "local",
            externalSub: null,
            passwordHash,
            createdAt: nowIso
          });
          return {
            id: inserted.id,
            email: inserted.email,
            displayName: inserted.displayName,
            role: inserted.role,
            authProvider: inserted.authProvider,
            createdAt: inserted.createdAt
          };
        }),

      loginLocal: (email, password) =>
        Effect.gen(function* () {
          const normalized = email.trim().toLowerCase();
          const user = yield* repos.findUserByEmail(normalized);
          if (!user || !user.passwordHash) {
            return yield* Effect.fail(new UnauthorizedError({ message: "Invalid email or password" }));
          }
          const ok = yield* auth.verifySecret(password, user.passwordHash);
          if (!ok) {
            return yield* Effect.fail(new UnauthorizedError({ message: "Invalid email or password" }));
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const sessionCookie = auth.signSessionCookie({
            userId: user.id,
            email: user.email,
            role: user.role,
            exp: Math.floor(nowMs / 1000) + 60 * 60 * 24 * 7
          });
          return {
            user: {
              id: user.id,
              email: user.email,
              displayName: user.displayName,
              role: user.role,
              authProvider: user.authProvider,
              createdAt: user.createdAt
            },
            sessionCookie
          };
        }),

      loginOrProvisionOidcUser: (info) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const nowIso = new Date(nowMs).toISOString();
          const email = info.email.trim().toLowerCase();
          let user = yield* repos.findUserByExternalSub("oidc", info.sub);
          if (!user) {
            user = yield* repos.findUserByEmail(email);
          }
          if (!user) {
            const totalUsers = yield* repos.countUsers();
            const id = Schema.decodeSync(UserId)(`usr_${auth.generateToken(10)}`);
            user = yield* repos.insertUser({
              id,
              email,
              displayName: info.name || email.split("@")[0] || "User",
              role: totalUsers === 0 ? "owner" : "member",
              authProvider: "oidc",
              externalSub: info.sub,
              passwordHash: null,
              createdAt: nowIso
            });
          }
          const sessionCookie = auth.signSessionCookie({
            userId: user.id,
            email: user.email,
            role: user.role,
            exp: Math.floor(nowMs / 1000) + 60 * 60 * 24 * 7
          });
          return {
            user: {
              id: user.id,
              email: user.email,
              displayName: user.displayName,
              role: user.role,
              authProvider: user.authProvider,
              createdAt: user.createdAt
            },
            sessionCookie
          };
        }),

      authenticateBearerKey: (plaintextKey) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const keyHash = auth.hashApiKey(plaintextKey);
          const record = yield* repos.findApiKeyByHash(keyHash);
          if (!record || record.revokedAt !== null) {
            return yield* Effect.fail(new UnauthorizedError({ message: "Invalid or revoked API key" }));
          }
          if (record.expiresAt !== null && nowMs >= Date.parse(record.expiresAt)) {
            return yield* Effect.fail(new UnauthorizedError({ message: "API key has expired" }));
          }
          const user = yield* repos.findUserById(record.userId);
          if (!user) {
            return yield* Effect.fail(new UnauthorizedError({ message: "API key owner not found" }));
          }
          yield* repos.touchApiKeyLastUsed(record.id, new Date(nowMs).toISOString());
          return {
            kind: "api_key" as const,
            userId: user.id,
            email: user.email,
            role: user.role,
            scopes: new Set(record.scopes),
            apiKeyId: record.id
          };
        }),

      authenticateSession: (cookie) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const claims = yield* auth.verifySessionCookie(cookie, nowMs);
          const user = yield* repos.findUserById(claims.userId);
          if (!user) {
            return yield* Effect.fail(new UnauthorizedError({ message: "Session user not found" }));
          }
          return {
            kind: "session" as const,
            userId: user.id,
            email: user.email,
            role: user.role,
            scopes: new Set(ALL_SCOPES)
          };
        }),

      mintApiKey: (principal, input) =>
        Effect.gen(function* () {
          if (principal.kind !== "session") {
            return yield* Effect.fail(new ForbiddenError({ message: "API keys can only be minted from an interactive session" }));
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const nowIso = new Date(nowMs).toISOString();
          if (input.expiresAt !== undefined && Number.isNaN(Date.parse(input.expiresAt))) {
            return yield* Effect.fail(new ValidationError({ message: "Invalid expiresAt timestamp", field: "expiresAt" }));
          }
          const generated = yield* auth.generateApiKey();
          const id = Schema.decodeSync(ApiKeyId)(`key_${auth.generateToken(10)}`);
          const inserted = yield* repos.insertApiKey({
            id,
            userId: principal.userId,
            name: input.name,
            keyPrefix: generated.prefix,
            keyHash: generated.hash,
            scopes: [...new Set(input.scopes)],
            expiresAt: input.expiresAt ?? null,
            lastUsedAt: null,
            revokedAt: null,
            createdAt: nowIso
          });
          return {
            apiKey: {
              id: inserted.id,
              userId: inserted.userId,
              name: inserted.name,
              keyPrefix: inserted.keyPrefix,
              scopes: inserted.scopes,
              expiresAt: inserted.expiresAt,
              lastUsedAt: inserted.lastUsedAt,
              revokedAt: inserted.revokedAt,
              createdAt: inserted.createdAt
            },
            plaintextKey: generated.plaintext
          };
        }),

      listApiKeys: (principal) => repos.listApiKeysByUser(principal.userId),

      revokeApiKey: (principal, keyId) =>
        Effect.gen(function* () {
          const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
          const revoked = yield* repos.revokeApiKey(keyId, principal.userId, nowIso);
          if (!revoked) {
            return yield* Effect.fail(new NotFoundError({ resource: "api_key", id: keyId }));
          }
        }),

      createArtifact: (principal, input) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "artifacts:write");
          const compiled = yield* compiler.compile({
            format: input.format,
            files: input.files,
            entryFile: input.entryFile,
            title: input.title
          });

          const nowMs = yield* Clock.currentTimeMillis;
          const nowIso = new Date(nowMs).toISOString();
          const artifactId = Schema.decodeSync(ArtifactId)(`art_${auth.generateToken(10)}`);
          const versionId = Schema.decodeSync(VersionId)(`ver_${auth.generateToken(10)}`);
          const v1 = Schema.decodeSync(VersionNumber)(1);
          const slug = input.slug ?? toSlug(input.title, auth.generateToken(3));
          const visibility = input.visibility ?? "unlisted";

          // Upload-before-commit per publish_protocol.qnt
          const storagePrefix = yield* uploadCompiledBundle(artifactId, 1, compiled);

          const artifact: Artifact = {
            id: artifactId,
            slug,
            ownerId: principal.userId,
            title: input.title,
            description: input.description ?? "",
            format: input.format,
            visibility,
            tags: input.tags ?? [],
            latestVersion: v1,
            createdAt: nowIso,
            updatedAt: nowIso
          };

          const version: ArtifactVersion = {
            id: versionId,
            artifactId,
            versionNumber: v1,
            entryFile: compiled.entryFile,
            manifest: compiled.manifest,
            distManifest: compiled.distManifest,
            contentHash: compiled.contentHash,
            totalBytes: compiled.totalBytes,
            storagePrefix,
            compileStatus: "ready",
            compileLog: compiled.compileLog,
            createdBy: principal.userId,
            createdAt: nowIso
          };

          yield* repos.insertArtifactWithV1(artifact, version);

          // Automatically create a share link if requested or if visibility is unlisted
          let shareLink: ShareLink | null = null;
          let shareUrl: string | null = null;
          if (input.share !== undefined || visibility === "unlisted") {
            const shareSpec = input.share ?? {};
            const passcodeHash = shareSpec.passcode
              ? yield* auth.hashSecret(shareSpec.passcode)
              : null;
            const shareId = Schema.decodeSync(ShareId)(`shr_${auth.generateToken(10)}`);
            const token = Schema.decodeSync(ShareToken)(auth.generateToken(18));
            const createdShare = yield* repos.insertShareLink({
              id: shareId,
              artifactId,
              pinnedVersion: shareSpec.pinVersion ? v1 : null,
              token,
              label: shareSpec.label ?? "Default share link",
              hasPasscode: passcodeHash !== null,
              passcodeHash,
              expiresAt: shareSpec.expiresAt ?? null,
              viewCount: 0,
              revokedAt: null,
              createdBy: principal.userId,
              createdAt: nowIso
            });
            shareLink = stripShareInternal(createdShare);
            shareUrl = `${publicBase()}/s/${createdShare.token}`;
          }

          const previewToken = auth.signPreviewToken({
            artifactId,
            versionNumber: v1,
            exp: Math.floor(nowMs / 1000) + config.previewTokenTtlSeconds
          });

          return {
            artifact,
            version,
            shareLink,
            viewUrl: `${publicBase()}/a/${artifact.slug}`,
            shareUrl,
            previewUrl: buildPreviewUrl(previewToken, version.entryFile)
          };
        }),

      publishVersion: (principal, idOrSlug, input) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "artifacts:write");
          const existing = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!existing) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* requireOwnerOrMember(principal, existing);

          const compiled = yield* compiler.compile({
            format: existing.format,
            files: input.files,
            entryFile: input.entryFile,
            title: input.title ?? existing.title
          });

          // Retry loop matching publish_protocol.qnt: on concurrent UNIQUE version conflict,
          // re-read latestVersion, upload to a fresh nonce-isolated prefix, and commit atomically.
          const maxAttempts = 5;
          let updatedArtifact: Artifact | null = null;
          let committedVersion: ArtifactVersion | null = null;

          for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const fresh = yield* repos.findArtifactByIdOrSlug(existing.id);
            if (!fresh) {
              return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: existing.id }));
            }
            const nextNum = Schema.decodeSync(VersionNumber)(fresh.latestVersion + 1);
            const nowMs = yield* Clock.currentTimeMillis;
            const nowIso = new Date(nowMs).toISOString();
            const storagePrefix = yield* uploadCompiledBundle(fresh.id, nextNum, compiled);

            const candidateVersion: ArtifactVersion = {
              id: Schema.decodeSync(VersionId)(`ver_${auth.generateToken(10)}`),
              artifactId: fresh.id,
              versionNumber: nextNum,
              entryFile: compiled.entryFile,
              manifest: compiled.manifest,
              distManifest: compiled.distManifest,
              contentHash: compiled.contentHash,
              totalBytes: compiled.totalBytes,
              storagePrefix,
              compileStatus: "ready",
              compileLog: compiled.compileLog,
              createdBy: principal.userId,
              createdAt: nowIso
            };

            const commitResult = yield* repos
              .commitNextVersion(candidateVersion, {
                title: input.title,
                description: input.description,
                visibility: input.visibility,
                tags: input.tags,
                updatedAt: nowIso
              })
              .pipe(Effect.either);

            if (commitResult._tag === "Right") {
              updatedArtifact = commitResult.right;
              committedVersion = candidateVersion;
              break;
            }
            if (commitResult.left._tag !== "ConflictError" || attempt === maxAttempts) {
              return yield* Effect.fail(commitResult.left);
            }
          }

          if (!updatedArtifact || !committedVersion) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }

          const nowMs = yield* Clock.currentTimeMillis;
          const previewToken = auth.signPreviewToken({
            artifactId: updatedArtifact.id,
            versionNumber: committedVersion.versionNumber,
            exp: Math.floor(nowMs / 1000) + config.previewTokenTtlSeconds
          });

          const shares = yield* repos.listSharesByArtifact(updatedArtifact.id);
          const activeShare = shares.find((s) => s.revokedAt === null) ?? null;

          return {
            artifact: updatedArtifact,
            version: committedVersion,
            shareLink: activeShare,
            viewUrl: `${publicBase()}/a/${updatedArtifact.slug}`,
            shareUrl: activeShare ? `${publicBase()}/s/${activeShare.token}` : null,
            previewUrl: buildPreviewUrl(previewToken, committedVersion.entryFile)
          };
        }),

      listArtifacts: (principal, filter) =>
        Effect.gen(function* () {
          if (principal) {
            yield* requireScope(principal, "artifacts:read");
            return yield* repos.listArtifacts({
              ...filter,
              ownerId: principal.role === "owner" ? undefined : principal.userId,
              includePublic: true
            });
          }
          // Anonymous callers can only list public artifacts
          return yield* repos.listArtifacts({
            ...filter,
            visibility: "public"
          });
        }),

      getArtifactDetail: (principal, idOrSlug, requestedVersion) =>
        Effect.gen(function* () {
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }

          // Enforce access_control.qnt: anonymous direct slug read allowed ONLY if visibility === "public"
          if (!principal) {
            if (artifact.visibility !== "public") {
              return yield* Effect.fail(
                new UnauthorizedError({ message: "Authentication or share link required" })
              );
            }
          } else {
            yield* requireScope(principal, "artifacts:read");
          }

          const versions = yield* repos.listVersions(artifact.id);
          const targetNum = requestedVersion ?? artifact.latestVersion;
          const activeVersion = versions.find((v) => v.versionNumber === targetNum);
          if (!activeVersion) {
            return yield* Effect.fail(
              new NotFoundError({ resource: "version", id: `${artifact.id}@v${targetNum}` })
            );
          }

          const nowMs = yield* Clock.currentTimeMillis;
          const previewToken = auth.signPreviewToken({
            artifactId: artifact.id,
            versionNumber: activeVersion.versionNumber,
            exp: Math.floor(nowMs / 1000) + config.previewTokenTtlSeconds
          });

          return {
            artifact,
            versions,
            activeVersion,
            previewToken,
            previewUrl: buildPreviewUrl(previewToken, activeVersion.entryFile),
            viewUrl: `${publicBase()}/a/${artifact.slug}`
          };
        }),

      updateArtifact: (principal, idOrSlug, input) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "artifacts:write");
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* requireOwnerOrMember(principal, artifact);
          const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
          const updated = yield* repos.updateArtifact(artifact.id, {
            ...input,
            updatedAt: nowIso
          });
          if (!updated) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          return updated;
        }),

      deleteArtifact: (principal, idOrSlug) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "artifacts:delete");
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* requireOwnerOrMember(principal, artifact);
          const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
          yield* repos.softDeleteArtifact(artifact.id, nowIso);
        }),

      getVersionFiles: (access, idOrSlug, versionNumber) =>
        Effect.gen(function* () {
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* authorizeVersionRead(access, artifact, versionNumber);
          const vNum = Schema.decodeSync(VersionNumber)(versionNumber);
          const version = yield* repos.findVersion(artifact.id, vNum);
          if (!version) {
            return yield* Effect.fail(new NotFoundError({ resource: "version", id: String(versionNumber) }));
          }
          const files: Array<SourceFileView> = [];
          for (const entry of version.manifest) {
            const isBinary = !isTextContentType(entry.contentType);
            if (isBinary || entry.bytes > 512 * 1024) {
              files.push({
                path: entry.path,
                contentType: entry.contentType,
                bytes: entry.bytes,
                content: null,
                isBinary: true
              });
            } else {
              const obj = yield* store.getObject(`${version.storagePrefix}/src/${entry.path}`);
              files.push({
                path: entry.path,
                contentType: entry.contentType,
                bytes: entry.bytes,
                content: new TextDecoder().decode(obj.data),
                isBinary: false
              });
            }
          }
          return {
            artifactId: artifact.id,
            versionNumber: version.versionNumber,
            entryFile: version.entryFile,
            files
          };
        }),

      downloadVersionZip: (access, idOrSlug, versionNumber) =>
        Effect.gen(function* () {
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* authorizeVersionRead(access, artifact, versionNumber);
          const vNum = Schema.decodeSync(VersionNumber)(versionNumber);
          const version = yield* repos.findVersion(artifact.id, vNum);
          if (!version) {
            return yield* Effect.fail(new NotFoundError({ resource: "version", id: String(versionNumber) }));
          }
          const entries: Record<string, Uint8Array> = {};
          for (const entry of version.manifest) {
            const obj = yield* store.getObject(`${version.storagePrefix}/src/${entry.path}`);
            entries[entry.path] = obj.data;
          }
          const zipped = zipSync(entries, { level: 6 });
          return {
            filename: `${artifact.slug}-v${version.versionNumber}.zip`,
            data: zipped
          };
        }),

      createShareLink: (principal, idOrSlug, input) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "shares:write");
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* requireOwnerOrMember(principal, artifact);

          if (input.pinnedVersion !== undefined) {
            if (input.pinnedVersion < 1 || input.pinnedVersion > artifact.latestVersion) {
              return yield* Effect.fail(
                new ValidationError({
                  message: `pinnedVersion must be between 1 and ${artifact.latestVersion}`,
                  field: "pinnedVersion"
                })
              );
            }
          }
          if (input.expiresAt !== undefined && Number.isNaN(Date.parse(input.expiresAt))) {
            return yield* Effect.fail(
              new ValidationError({ message: "Invalid expiresAt timestamp", field: "expiresAt" })
            );
          }

          const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
          const passcodeHash = input.passcode ? yield* auth.hashSecret(input.passcode) : null;
          const id = Schema.decodeSync(ShareId)(`shr_${auth.generateToken(10)}`);
          const token = Schema.decodeSync(ShareToken)(auth.generateToken(18));

          const inserted = yield* repos.insertShareLink({
            id,
            artifactId: artifact.id,
            pinnedVersion: input.pinnedVersion ?? null,
            token,
            label: input.label ?? "Share link",
            hasPasscode: passcodeHash !== null,
            passcodeHash,
            expiresAt: input.expiresAt ?? null,
            viewCount: 0,
            revokedAt: null,
            createdBy: principal.userId,
            createdAt: nowIso
          });

          return {
            share: stripShareInternal(inserted),
            shareUrl: `${publicBase()}/s/${inserted.token}`
          };
        }),

      listShareLinks: (principal, idOrSlug) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "artifacts:read");
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* requireOwnerOrMember(principal, artifact);
          return yield* repos.listSharesByArtifact(artifact.id);
        }),

      revokeShareLink: (principal, idOrSlug, shareId) =>
        Effect.gen(function* () {
          yield* requireScope(principal, "shares:write");
          const artifact = yield* repos.findArtifactByIdOrSlug(idOrSlug);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: idOrSlug }));
          }
          yield* requireOwnerOrMember(principal, artifact);
          const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
          const revoked = yield* repos.revokeShareLink(artifact.id, shareId, nowIso);
          if (!revoked) {
            return yield* Effect.fail(new NotFoundError({ resource: "share", id: shareId }));
          }
        }),

      unlockShareLink: (token, passcode) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const parsedToken = Schema.decodeUnknownEither(ShareToken)(token);
          if (parsedToken._tag === "Left") {
            return yield* Effect.fail(new NotFoundError({ resource: "share", id: token }));
          }
          const share = yield* repos.findShareByToken(parsedToken.right);
          if (!share || share.revokedAt !== null) {
            return yield* Effect.fail(new NotFoundError({ resource: "share", id: token }));
          }
          if (share.expiresAt !== null && nowMs >= Date.parse(share.expiresAt)) {
            return yield* Effect.fail(
              new ShareExpiredError({ shareToken: token, message: "Share link has expired" })
            );
          }
          if (share.passcodeHash !== null) {
            const ok = yield* auth.verifySecret(passcode, share.passcodeHash);
            if (!ok) {
              return yield* Effect.fail(new UnauthorizedError({ message: "Incorrect passcode" }));
            }
          }
          return {
            unlockCookie: auth.signShareUnlockCookie(share.token, nowMs)
          };
        }),

      resolveShareLink: (token, unlockCookie) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const parsedToken = Schema.decodeUnknownEither(ShareToken)(token);
          if (parsedToken._tag === "Left") {
            return yield* Effect.fail(new NotFoundError({ resource: "share", id: token }));
          }
          const share = yield* repos.findShareByToken(parsedToken.right);
          if (!share || share.revokedAt !== null) {
            return yield* Effect.fail(new NotFoundError({ resource: "share", id: token }));
          }
          if (share.expiresAt !== null && nowMs >= Date.parse(share.expiresAt)) {
            return yield* Effect.fail(
              new ShareExpiredError({ shareToken: token, message: "Share link has expired" })
            );
          }
          const artifact = yield* repos.findArtifactByIdOrSlug(share.artifactId);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: share.artifactId }));
          }

          // Passcode check per access_control.qnt
          if (share.passcodeHash !== null) {
            const unlocked =
              unlockCookie !== undefined &&
              auth.verifyShareUnlockCookie(share.token, unlockCookie, nowMs);
            if (!unlocked) {
              return {
                status: "locked" as const,
                share: stripShareInternal(share),
                artifact: null,
                versions: [],
                activeVersion: null,
                previewToken: null,
                previewUrl: null
              };
            }
          }

          const versions = yield* repos.listVersions(artifact.id);
          const resolvedNumber = share.pinnedVersion ?? artifact.latestVersion;
          const activeVersion = versions.find((v) => v.versionNumber === resolvedNumber);
          if (!activeVersion) {
            return yield* Effect.fail(
              new NotFoundError({ resource: "version", id: `${artifact.id}@v${resolvedNumber}` })
            );
          }

          yield* repos.incrementShareViewCount(share.id);

          const previewToken = auth.signPreviewToken({
            artifactId: artifact.id,
            versionNumber: activeVersion.versionNumber,
            shareId: share.id,
            exp: Math.floor(nowMs / 1000) + config.previewTokenTtlSeconds
          });

          return {
            status: "unlocked" as const,
            share: stripShareInternal({ ...share, viewCount: share.viewCount + 1 }),
            artifact,
            versions: share.pinnedVersion !== null ? [activeVersion] : versions,
            activeVersion,
            previewToken,
            previewUrl: buildPreviewUrl(previewToken, activeVersion.entryFile)
          };
        }),

      readPreviewAsset: (signedToken, relativeAssetPath) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const claims = yield* auth.verifyPreviewToken(signedToken, nowMs);

          // If minted from a share link, re-verify immediate revocation & expiry!
          if (claims.shareId) {
            const share = yield* repos.findShareById(claims.shareId);
            if (
              !share ||
              share.revokedAt !== null ||
              (share.expiresAt !== null && nowMs >= Date.parse(share.expiresAt))
            ) {
              return yield* Effect.fail(new UnauthorizedError({ message: "Share link is no longer active" }));
            }
          }

          const artifact = yield* repos.findArtifactByIdOrSlug(claims.artifactId);
          if (!artifact) {
            return yield* Effect.fail(new NotFoundError({ resource: "artifact", id: claims.artifactId }));
          }
          const version = yield* repos.findVersion(claims.artifactId, claims.versionNumber);
          if (!version) {
            return yield* Effect.fail(
              new NotFoundError({ resource: "version", id: `${claims.artifactId}@v${claims.versionNumber}` })
            );
          }

          const safePath = normalizeSafeRelativePath(relativeAssetPath);
          if (!safePath) {
            return yield* Effect.fail(
              new ValidationError({ message: "Invalid asset path", field: "path" })
            );
          }

          const entry = version.distManifest.find((f) => f.path === safePath);
          if (!entry) {
            return yield* Effect.fail(new NotFoundError({ resource: "asset", id: safePath }));
          }

          const obj = yield* store.getObject(`${version.storagePrefix}/dist/${safePath}`);
          return {
            data: obj.data,
            contentType: entry.contentType,
            etag: `"${entry.sha256}"`,
            format: artifact.format
          };
        })
    };

    return service;
  })
);
