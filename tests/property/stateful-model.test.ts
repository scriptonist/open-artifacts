import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Effect, FastCheck as fc, Layer, ManagedRuntime, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { AuthServiceLive } from "@open-artifacts/adapter-auth";
import { EsbuildCompilerLive } from "@open-artifacts/adapter-compiler";
import { SqliteReposLive } from "@open-artifacts/adapter-db-sql";
import { LocalFsArtifactStoreLive } from "@open-artifacts/adapter-storage-fs";
import {
  ArtifactService,
  ArtifactServiceLive,
  ArtifactStore,
  DatabaseRepos,
  RegistryConfig
} from "@open-artifacts/core";
import {
  type ArtifactVisibility,
  type AuthPrincipal,
  VersionNumber,
  normalizeSafeRelativePath
} from "@open-artifacts/domain";

describe("Property-Based & Stateful Model Verification (Formal Spec -> Runtime Bridge)", () => {
  it("fuzzes SafeRelativePath across 2,000 arbitrary & adversarial strings", () => {
    const adversarial = fc.oneof(
      fc.string({ minLength: 0, maxLength: 60 }),
      fc.tuple(
        fc.constantFrom("../", "..\\", "/etc/", "C:", "./", "a/../../", "%2e%2e/", "a/\0/"),
        fc.string({ minLength: 0, maxLength: 20 })
      ).map(([a, b]) => a + b),
      fc.array(fc.constantFrom("a", "b", "index.html", "..", ".", "", "app.js"), {
        minLength: 1,
        maxLength: 5
      }).map((parts) => parts.join("/"))
    );

    fc.assert(
      fc.property(adversarial, (candidate) => {
        const res = normalizeSafeRelativePath(candidate);
        if (res === null) return true;
        // Every accepted path MUST satisfy strict confinement invariants:
        expect(res.length).toBeGreaterThan(0);
        expect(res.startsWith("/")).toBe(false);
        expect(res.endsWith("/")).toBe(false);
        expect(res.includes("..")).toBe(false);
        expect(res.includes("\\")).toBe(false);
        expect(res.includes("\0")).toBe(false);
        const resolved = path.posix.resolve("/sandbox-root", res);
        expect(resolved.startsWith("/sandbox-root/")).toBe(true);
        // Idempotent normalization
        expect(normalizeSafeRelativePath(res)).toBe(res);
        return true;
      }),
      { numRuns: 2000 }
    );
  });

  it("verifies access_control.qnt and publish_protocol.qnt invariants over randomized stateful traces", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-prop-"));
    try {
      const infra = Layer.mergeAll(
        Layer.succeed(RegistryConfig, {
          publicBaseUrl: "http://localhost:3000",
          previewOrigin: null,
          maxUploadBytes: 5 * 1024 * 1024,
          maxFilesPerBundle: 50,
          previewTokenTtlSeconds: 600
        }),
        LocalFsArtifactStoreLive({ rootDir: tmpDir }),
        SqliteReposLive(":memory:"),
        AuthServiceLive({
          sessionSecret: "prop-session-secret-0123456789abcdef",
          previewSigningSecret: "prop-preview-secret-fedcba9876543210"
        }),
        EsbuildCompilerLive()
      );
      const appLayer = Layer.merge(infra, ArtifactServiceLive.pipe(Layer.provide(infra)));
      const runtime = ManagedRuntime.make(appLayer);

      try {
        // Bootstrap owner
        const owner = await runtime.runPromise(
          Effect.flatMap(ArtifactService, (s) => s.bootstrapOwner("owner@test.local", "pw123456"))
        );
        const ownerPrincipal: AuthPrincipal = {
          kind: "session",
          userId: owner.id,
          email: owner.email,
          role: "owner",
          scopes: new Set(["artifacts:read", "artifacts:write", "artifacts:delete", "shares:write"])
        };

        // Reference Model State (mirrors Quint formal specs)
        interface ModelArtifact {
          id: string;
          slug: string;
          visibility: ArtifactVisibility;
          latestVersion: number;
          versionHashes: Map<number, string>;
          deleted: boolean;
        }
        interface ModelShare {
          id: string;
          token: string;
          artifactId: string;
          pinnedVersion: number | null;
          passcode: string | null;
          unlockCookie: string | null;
          revoked: boolean;
        }

        const modelArtifacts: ModelArtifact[] = [];
        const modelShares: ModelShare[] = [];

        type Op =
          | { readonly kind: "create"; readonly vis: ArtifactVisibility; readonly body: string }
          | { readonly kind: "push"; readonly idx: number; readonly body: string }
          | { readonly kind: "concurrent_push"; readonly idx: number; readonly bodyA: string; readonly bodyB: string }
          | { readonly kind: "set_vis"; readonly idx: number; readonly vis: ArtifactVisibility }
          | { readonly kind: "create_share"; readonly idx: number; readonly pinV1: boolean; readonly passcode: string | null }
          | { readonly kind: "unlock_share"; readonly sIdx: number; readonly guess: string }
          | { readonly kind: "revoke_share"; readonly sIdx: number }
          | { readonly kind: "anon_read_slug"; readonly idx: number }
          | { readonly kind: "anon_resolve_share"; readonly sIdx: number };

        const opArb: fc.Arbitrary<Op> = fc.oneof(
          fc.record({
            kind: fc.constant("create" as const),
            vis: fc.constantFrom<ArtifactVisibility>("private", "unlisted", "public"),
            body: fc.string({ minLength: 1, maxLength: 20 })
          }),
          fc.record({
            kind: fc.constant("push" as const),
            idx: fc.nat({ max: 3 }),
            body: fc.string({ minLength: 1, maxLength: 20 })
          }),
          fc.record({
            kind: fc.constant("concurrent_push" as const),
            idx: fc.nat({ max: 3 }),
            bodyA: fc.string({ minLength: 1, maxLength: 16 }),
            bodyB: fc.string({ minLength: 1, maxLength: 16 })
          }),
          fc.record({
            kind: fc.constant("set_vis" as const),
            idx: fc.nat({ max: 3 }),
            vis: fc.constantFrom<ArtifactVisibility>("private", "unlisted", "public")
          }),
          fc.record({
            kind: fc.constant("create_share" as const),
            idx: fc.nat({ max: 3 }),
            pinV1: fc.boolean(),
            passcode: fc.constantFrom<string | null>(null, "pass1234")
          }),
          fc.record({
            kind: fc.constant("unlock_share" as const),
            sIdx: fc.nat({ max: 5 }),
            guess: fc.constantFrom("pass1234", "wrong999")
          }),
          fc.record({
            kind: fc.constant("revoke_share" as const),
            sIdx: fc.nat({ max: 5 })
          }),
          fc.record({
            kind: fc.constant("anon_read_slug" as const),
            idx: fc.nat({ max: 3 })
          }),
          fc.record({
            kind: fc.constant("anon_resolve_share" as const),
            sIdx: fc.nat({ max: 5 })
          })
        );

        const traces = fc.sample(fc.array(opArb, { minLength: 18, maxLength: 28 }), {
          numRuns: 12,
          seed: 424242
        });

        for (const ops of traces) {
          for (const op of ops) {
            if (op.kind === "create" && modelArtifacts.length < 4) {
              const res = await runtime.runPromise(
                Effect.flatMap(ArtifactService, (s) =>
                  s.createArtifact(ownerPrincipal, {
                    title: `Art ${modelArtifacts.length + 1}`,
                    format: "html",
                    visibility: op.vis,
                    files: [{ path: "index.html", content: `<h1>${op.body}</h1>` }]
                  })
                )
              );
              const m: ModelArtifact = {
                id: res.artifact.id,
                slug: res.artifact.slug,
                visibility: res.artifact.visibility,
                latestVersion: 1,
                versionHashes: new Map([[1, res.version.contentHash]]),
                deleted: false
              };
              modelArtifacts.push(m);
              if (res.shareLink) {
                modelShares.push({
                  id: res.shareLink.id,
                  token: res.shareLink.token,
                  artifactId: res.artifact.id,
                  pinnedVersion: res.shareLink.pinnedVersion,
                  passcode: null,
                  unlockCookie: null,
                  revoked: false
                });
              }
            } else if (op.kind === "push" && modelArtifacts.length > 0) {
              const target = modelArtifacts[op.idx % modelArtifacts.length]!;
              const res = await runtime.runPromise(
                Effect.flatMap(ArtifactService, (s) =>
                  s.publishVersion(ownerPrincipal, target.id, {
                    files: [{ path: "index.html", content: `<p>${op.body}</p>` }]
                  })
                )
              );
              expect(res.version.versionNumber).toBe(target.latestVersion + 1);
              target.latestVersion = res.version.versionNumber;
              target.versionHashes.set(res.version.versionNumber, res.version.contentHash);
            } else if (op.kind === "concurrent_push" && modelArtifacts.length > 0) {
              // Concurrent race test per publish_protocol.qnt: two simultaneous publishers!
              const target = modelArtifacts[op.idx % modelArtifacts.length]!;
              const before = target.latestVersion;
              const [r1, r2] = await runtime.runPromise(
                Effect.all(
                  [
                    Effect.flatMap(ArtifactService, (s) =>
                      s.publishVersion(ownerPrincipal, target.id, {
                        files: [{ path: "index.html", content: `<p>A:${op.bodyA}</p>` }]
                      })
                    ),
                    Effect.flatMap(ArtifactService, (s) =>
                      s.publishVersion(ownerPrincipal, target.id, {
                        files: [{ path: "index.html", content: `<p>B:${op.bodyB}</p>` }]
                      })
                    )
                  ],
                  { concurrency: "unbounded" }
                )
              );
              const nums = [r1.version.versionNumber, r2.version.versionNumber].sort((a, b) => a - b);
              expect(nums).toEqual([before + 1, before + 2]);
              target.latestVersion = before + 2;
              target.versionHashes.set(r1.version.versionNumber, r1.version.contentHash);
              target.versionHashes.set(r2.version.versionNumber, r2.version.contentHash);
            } else if (op.kind === "set_vis" && modelArtifacts.length > 0) {
              const target = modelArtifacts[op.idx % modelArtifacts.length]!;
              await runtime.runPromise(
                Effect.flatMap(ArtifactService, (s) =>
                  s.updateArtifact(ownerPrincipal, target.id, { visibility: op.vis })
                )
              );
              target.visibility = op.vis;
            } else if (op.kind === "create_share" && modelArtifacts.length > 0 && modelShares.length < 8) {
              const target = modelArtifacts[op.idx % modelArtifacts.length]!;
              const pinned = op.pinV1 ? Schema.decodeSync(VersionNumber)(1) : undefined;
              const res = await runtime.runPromise(
                Effect.flatMap(ArtifactService, (s) =>
                  s.createShareLink(ownerPrincipal, target.id, {
                    pinnedVersion: pinned,
                    passcode: op.passcode ?? undefined
                  })
                )
              );
              modelShares.push({
                id: res.share.id,
                token: res.share.token,
                artifactId: target.id,
                pinnedVersion: res.share.pinnedVersion,
                passcode: op.passcode,
                unlockCookie: null,
                revoked: false
              });
            } else if (op.kind === "unlock_share" && modelShares.length > 0) {
              const sh = modelShares[op.sIdx % modelShares.length]!;
              const res = await runtime.runPromise(
                Effect.either(
                  Effect.flatMap(ArtifactService, (s) => s.unlockShareLink(sh.token, op.guess))
                )
              );
              if (sh.revoked) {
                expect(res._tag).toBe("Left");
              } else if (sh.passcode === null || op.guess === sh.passcode) {
                expect(res._tag).toBe("Right");
                if (res._tag === "Right") sh.unlockCookie = res.right.unlockCookie;
              } else {
                expect(res._tag).toBe("Left");
              }
            } else if (op.kind === "revoke_share" && modelShares.length > 0) {
              const sh = modelShares[op.sIdx % modelShares.length]!;
              if (!sh.revoked) {
                await runtime.runPromise(
                  Effect.flatMap(ArtifactService, (s) =>
                    s.revokeShareLink(ownerPrincipal, sh.artifactId, sh.id as never)
                  )
                );
                sh.revoked = true;
              }
            } else if (op.kind === "anon_read_slug" && modelArtifacts.length > 0) {
              const target = modelArtifacts[op.idx % modelArtifacts.length]!;
              const res = await runtime.runPromise(
                Effect.either(
                  Effect.flatMap(ArtifactService, (s) => s.getArtifactDetail(null, target.slug))
                )
              );
              // INVARIANT noUnauthorizedRead: anonymous slug read succeeds IFF public
              if (target.visibility === "public") {
                expect(res._tag).toBe("Right");
                if (res._tag === "Right") {
                  expect(res.right.activeVersion.versionNumber).toBe(target.latestVersion);
                }
              } else {
                expect(res._tag).toBe("Left");
              }
            } else if (op.kind === "anon_resolve_share" && modelShares.length > 0) {
              const sh = modelShares[op.sIdx % modelShares.length]!;
              const art = modelArtifacts.find((a) => a.id === sh.artifactId)!;
              const res = await runtime.runPromise(
                Effect.either(
                  Effect.flatMap(ArtifactService, (s) =>
                    s.resolveShareLink(sh.token, sh.unlockCookie ?? undefined)
                  )
                )
              );
              // INVARIANT revocationIsImmediate
              if (sh.revoked) {
                expect(res._tag).toBe("Left");
              } else if (sh.passcode !== null && sh.unlockCookie === null) {
                expect(res._tag).toBe("Right");
                if (res._tag === "Right") {
                  expect(res.right.status).toBe("locked");
                  expect(res.right.previewToken).toBeNull();
                }
              } else {
                expect(res._tag).toBe("Right");
                if (res._tag === "Right") {
                  expect(res.right.status).toBe("unlocked");
                  // INVARIANT pinnedShareImmutability
                  const expectedV = sh.pinnedVersion ?? art.latestVersion;
                  expect(res.right.activeVersion?.versionNumber).toBe(expectedV);
                  // INVARIANT noDanglingStorageRef: preview asset actually exists in ArtifactStore
                  const asset = await runtime.runPromise(
                    Effect.flatMap(ArtifactService, (s) =>
                      s.readPreviewAsset(res.right.previewToken!, res.right.activeVersion!.entryFile)
                    )
                  );
                  expect(asset.data.byteLength).toBeGreaterThan(0);
                }
              }
            }
          }

          // After every trace, verify publish_protocol.qnt global invariants across ALL artifacts
          for (const m of modelArtifacts) {
            const versions = await runtime.runPromise(
              Effect.flatMap(DatabaseRepos, (r) => r.listVersions(m.id as never))
            );
            // strictVersionMonotonicity: contiguous 1..latestVersion
            const sortedNums = versions.map((v) => v.versionNumber).sort((a, b) => a - b);
            const expectedSeq = Array.from({ length: m.latestVersion }, (_, i) => i + 1);
            expect(sortedNums).toEqual(expectedSeq);

            // versionImmutability & noDanglingStorageRef
            for (const v of versions) {
              expect(v.contentHash).toBe(m.versionHashes.get(v.versionNumber));
              const head = await runtime.runPromise(
                Effect.flatMap(ArtifactStore, (st) =>
                  st.headObject(`${v.storagePrefix}/dist/${v.entryFile}`)
                )
              );
              expect(head).not.toBeNull();
            }
          }
        }
      } finally {
        await runtime.dispose();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
