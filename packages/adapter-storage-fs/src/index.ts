import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Effect, Layer } from "effect";
import { ArtifactStore, type ArtifactStoreShape } from "@open-artifacts/core";
import { NotFoundError, StorageError } from "@open-artifacts/domain";

export interface LocalFsStorageConfig {
  readonly rootDir: string;
}

function resolveConfined(rootDir: string, key: string): Effect.Effect<string, StorageError> {
  const cleaned = key.replace(/^\/+/, "");
  if (cleaned.length === 0 || cleaned.includes("\0") || cleaned.includes("..")) {
    return Effect.fail(new StorageError({ operation: "resolvePath", key }));
  }
  const absRoot = path.resolve(rootDir);
  const target = path.resolve(absRoot, cleaned);
  if (target !== absRoot && !target.startsWith(`${absRoot}${path.sep}`)) {
    return Effect.fail(new StorageError({ operation: "resolvePath", key }));
  }
  return Effect.succeed(target);
}

function metaPath(filePath: string): string {
  return `${filePath}.oa-meta.json`;
}

async function walkFiles(dir: string, rootDir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, rootDir, out);
    } else if (entry.isFile() && !entry.name.endsWith(".oa-meta.json") && !entry.name.includes(".tmp-")) {
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      out.push(rel);
    }
  }
}

export function makeLocalFsArtifactStore(config: LocalFsStorageConfig): ArtifactStoreShape {
  const absRoot = path.resolve(config.rootDir);

  return {
    putObject: (key, data, contentType) =>
      Effect.gen(function* () {
        const target = yield* resolveConfined(absRoot, key);
        yield* Effect.tryPromise({
          try: async () => {
            await fs.mkdir(path.dirname(target), { recursive: true });
            const tmp = `${target}.tmp-${randomBytes(6).toString("hex")}`;
            await fs.writeFile(tmp, data);
            await fs.rename(tmp, target);
            await fs.writeFile(metaPath(target), JSON.stringify({ contentType }), "utf8");
          },
          catch: (cause) => new StorageError({ operation: "putObject", key, cause })
        });
      }),

    getObject: (key) =>
      Effect.gen(function* () {
        const target = yield* resolveConfined(absRoot, key);
        return yield* Effect.tryPromise({
          try: async () => {
            const buf = await fs.readFile(target);
            let contentType = "application/octet-stream";
            try {
              const rawMeta = await fs.readFile(metaPath(target), "utf8");
              const parsed = JSON.parse(rawMeta) as { contentType?: string };
              if (parsed.contentType) contentType = parsed.contentType;
            } catch {
              // ignore missing sidecar
            }
            return { data: new Uint8Array(buf), contentType };
          },
          catch: (cause) => {
            if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") {
              return new NotFoundError({ resource: "blob", id: key });
            }
            return new StorageError({ operation: "getObject", key, cause });
          }
        });
      }),

    headObject: (key) =>
      Effect.gen(function* () {
        const target = yield* resolveConfined(absRoot, key);
        return yield* Effect.tryPromise({
          try: async () => {
            try {
              const stat = await fs.stat(target);
              let contentType = "application/octet-stream";
              try {
                const rawMeta = await fs.readFile(metaPath(target), "utf8");
                const parsed = JSON.parse(rawMeta) as { contentType?: string };
                if (parsed.contentType) contentType = parsed.contentType;
              } catch {
                // ignore
              }
              return { bytes: stat.size, contentType };
            } catch (err: unknown) {
              if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
              throw err;
            }
          },
          catch: (cause) => new StorageError({ operation: "headObject", key, cause })
        });
      }),

    listKeys: (prefix) =>
      Effect.tryPromise({
        try: async () => {
          const all: string[] = [];
          await walkFiles(absRoot, absRoot, all);
          const cleaned = prefix.replace(/^\/+/, "");
          return all.filter((k) => k.startsWith(cleaned)).sort();
        },
        catch: (cause) => new StorageError({ operation: "listKeys", key: prefix, cause })
      }),

    deletePrefix: (prefix) =>
      Effect.gen(function* () {
        const cleaned = prefix.replace(/^\/+/, "");
        const keys = yield* makeLocalFsArtifactStore(config).listKeys(cleaned);
        yield* Effect.tryPromise({
          try: async () => {
            for (const k of keys) {
              const target = path.resolve(absRoot, k);
              await fs.rm(target, { force: true });
              await fs.rm(metaPath(target), { force: true });
            }
          },
          catch: (cause) => new StorageError({ operation: "deletePrefix", key: prefix, cause })
        });
      }),

    healthCheck: () =>
      Effect.tryPromise({
        try: async () => {
          await fs.mkdir(absRoot, { recursive: true });
          const probe = path.join(absRoot, `.health-${randomBytes(4).toString("hex")}`);
          await fs.writeFile(probe, "ok");
          await fs.rm(probe, { force: true });
        },
        catch: (cause) => new StorageError({ operation: "healthCheck", cause })
      })
  };
}

export const LocalFsArtifactStoreLive = (config: LocalFsStorageConfig) =>
  Layer.succeed(ArtifactStore, makeLocalFsArtifactStore(config));
