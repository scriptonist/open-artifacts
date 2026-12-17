import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeLocalFsArtifactStore } from "./index.js";

describe("LocalFsArtifactStore conformance", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-fs-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("puts, heads, gets, lists, and deletes blobs cleanly", async () => {
    const store = makeLocalFsArtifactStore({ rootDir: tmpDir });
    const bytes = new TextEncoder().encode("<h1>hello</h1>");

    await Effect.runPromise(store.healthCheck());
    await Effect.runPromise(store.putObject("artifacts/a1/v1/dist/index.html", bytes, "text/html; charset=utf-8"));

    const head = await Effect.runPromise(store.headObject("artifacts/a1/v1/dist/index.html"));
    expect(head).toEqual({ bytes: bytes.byteLength, contentType: "text/html; charset=utf-8" });

    const obj = await Effect.runPromise(store.getObject("artifacts/a1/v1/dist/index.html"));
    expect(new TextDecoder().decode(obj.data)).toBe("<h1>hello</h1>");
    expect(obj.contentType).toBe("text/html; charset=utf-8");

    const keys = await Effect.runPromise(store.listKeys("artifacts/a1/"));
    expect(keys).toEqual(["artifacts/a1/v1/dist/index.html"]);

    await Effect.runPromise(store.deletePrefix("artifacts/a1/"));
    const afterDelete = await Effect.runPromise(store.headObject("artifacts/a1/v1/dist/index.html"));
    expect(afterDelete).toBeNull();
  });

  it("rejects path traversal keys", async () => {
    const store = makeLocalFsArtifactStore({ rootDir: tmpDir });
    const res = await Effect.runPromise(
      Effect.either(store.putObject("../../etc/evil", new Uint8Array([1]), "text/plain"))
    );
    expect(res._tag).toBe("Left");
    if (res._tag === "Left") {
      expect(res.left._tag).toBe("StorageError");
    }
  });
});
