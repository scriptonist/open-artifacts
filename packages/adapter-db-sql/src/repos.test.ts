import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  ArtifactId,
  SafeRelativePath,
  Slug,
  UserId,
  VersionId,
  VersionNumber
} from "@open-artifacts/domain";
import { makeSqlDatabaseRepos, makeSqliteExecutor } from "./index.js";

describe("SQL Repository conformance (SQLite)", () => {
  it("enforces atomic unique version commits on concurrent publish races", async () => {
    const exec = makeSqliteExecutor(":memory:");
    const repos = makeSqlDatabaseRepos(exec);

    const ownerId = Schema.decodeSync(UserId)("usr_owner1");
    await Effect.runPromise(
      repos.insertUser({
        id: ownerId,
        email: "owner@example.com",
        displayName: "Owner",
        role: "owner",
        authProvider: "local",
        externalSub: null,
        passwordHash: "hash",
        createdAt: "2026-01-01T00:00:00.000Z"
      })
    );

    const artId = Schema.decodeSync(ArtifactId)("art_race1");
    const slug = Schema.decodeSync(Slug)("race-demo");
    const entry = Schema.decodeSync(SafeRelativePath)("index.html");
    const v1Num = Schema.decodeSync(VersionNumber)(1);
    const v2Num = Schema.decodeSync(VersionNumber)(2);

    await Effect.runPromise(
      repos.insertArtifactWithV1(
        {
          id: artId,
          slug,
          ownerId,
          title: "Race Demo",
          description: "",
          format: "html",
          visibility: "public",
          tags: ["demo"],
          latestVersion: v1Num,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z"
        },
        {
          id: Schema.decodeSync(VersionId)("ver_v1"),
          artifactId: artId,
          versionNumber: v1Num,
          entryFile: entry,
          manifest: [],
          distManifest: [],
          contentHash: "hash_v1",
          totalBytes: 10,
          storagePrefix: "artifacts/art_race1/v1-a",
          compileStatus: "ready",
          compileLog: null,
          createdBy: ownerId,
          createdAt: "2026-01-01T00:00:00.000Z"
        }
      )
    );

    // First v2 commit succeeds
    const updated = await Effect.runPromise(
      repos.commitNextVersion(
        {
          id: Schema.decodeSync(VersionId)("ver_v2a"),
          artifactId: artId,
          versionNumber: v2Num,
          entryFile: entry,
          manifest: [],
          distManifest: [],
          contentHash: "hash_v2a",
          totalBytes: 12,
          storagePrefix: "artifacts/art_race1/v2-a",
          compileStatus: "ready",
          compileLog: null,
          createdBy: ownerId,
          createdAt: "2026-01-01T00:01:00.000Z"
        },
        { updatedAt: "2026-01-01T00:01:00.000Z" }
      )
    );
    expect(updated.latestVersion).toBe(2);

    // Competing stale v2 commit MUST fail with ConflictError (never overwrite v2!)
    const conflict = await Effect.runPromise(
      Effect.either(
        repos.commitNextVersion(
          {
            id: Schema.decodeSync(VersionId)("ver_v2b"),
            artifactId: artId,
            versionNumber: v2Num,
            entryFile: entry,
            manifest: [],
            distManifest: [],
            contentHash: "hash_v2b",
            totalBytes: 14,
            storagePrefix: "artifacts/art_race1/v2-b",
            compileStatus: "ready",
            compileLog: null,
            createdBy: ownerId,
            createdAt: "2026-01-01T00:01:01.000Z"
          },
          { updatedAt: "2026-01-01T00:01:01.000Z" }
        )
      )
    );
    expect(conflict._tag).toBe("Left");
    if (conflict._tag === "Left") {
      expect(conflict.left._tag).toBe("ConflictError");
    }

    const v2Stored = await Effect.runPromise(repos.findVersion(artId, v2Num));
    expect(v2Stored?.contentHash).toBe("hash_v2a");
    await exec.close();
  });
});
