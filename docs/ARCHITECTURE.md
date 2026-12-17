# Architecture & Cloud-Agnostic Abstractions

Open Artifacts isolates all infrastructure concerns behind **Effect `Context.Tag` services** in `packages/core` and wires concrete adapters at startup in `apps/server/src/layers.ts` using 12-factor environment configuration (`Effect.Config`).

## Swappable Service Boundaries

| Service (`packages/core`) | Standard | Adapters |
| :--- | :--- | :--- |
| `ArtifactStore` | S3 API (SigV4) | `@open-artifacts/adapter-storage-s3` (DO Spaces, AWS S3, R2, MinIO, B2) & `@open-artifacts/adapter-storage-fs` |
| `DatabaseRepos` | Standard SQL | `@open-artifacts/adapter-db-sql` (`PostgresReposLive` via `pg` & `SqliteReposLive` via built-in `node:sqlite`) |
| `AuthService` | OIDC + Bearer + scrypt | `@open-artifacts/adapter-auth` (Local owner bootstrap, generic OIDC discovery + PKCE, scoped `oa_live_` API keys, HMAC preview tokens) |
| `ArtifactCompiler` | Isolated `worker_threads` | `@open-artifacts/adapter-compiler` (`esbuild` virtual-FS worker with browser-only package allowlist & timeout) |

## Formal Verification & Security Invariants

- `spec/formal/access_control.qnt` formally verifies `noUnauthorizedRead`, `revocationIsImmediate`, `pinnedShareImmutability`, `apiKeyScopeEnforcement`, and `previewTokenScopeConfinement`.
- `spec/formal/publish_protocol.qnt` formally verifies upload-before-commit ordering (`noDanglingStorageRef`), strict contiguous version monotonicity under concurrent publishers (`strictVersionMonotonicity`), and version immutability (`versionImmutability`).
- `tests/property/stateful-model.test.ts` bridges the formal specifications directly to the live Effect services via `effect/FastCheck` randomized interleaved traces and concurrent publish races.
