import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { Effect, Layer } from "effect";
import { ArtifactStore, type ArtifactStoreShape } from "@open-artifacts/core";
import { NotFoundError, StorageError } from "@open-artifacts/domain";

export interface S3StorageConfig {
  readonly endpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle?: boolean;
  readonly keyPrefix?: string;
}

function isNotFoundS3Error(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e?.name === "NoSuchKey" ||
    e?.name === "NotFound" ||
    e?.$metadata?.httpStatusCode === 404
  );
}

export function makeS3ArtifactStore(config: S3StorageConfig): ArtifactStoreShape {
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle ?? false,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey
    }
  });

  const prefix = config.keyPrefix ? `${config.keyPrefix.replace(/^\/+|\/+$/g, "")}/` : "";
  const fullKey = (key: string) => `${prefix}${key.replace(/^\/+/, "")}`;
  const stripPrefix = (k: string) => (prefix && k.startsWith(prefix) ? k.slice(prefix.length) : k);

  return {
    putObject: (key, data, contentType) =>
      Effect.tryPromise({
        try: async () => {
          await client.send(
            new PutObjectCommand({
              Bucket: config.bucket,
              Key: fullKey(key),
              Body: data,
              ContentType: contentType,
              CacheControl: "public, max-age=31536000, immutable"
            })
          );
        },
        catch: (cause) => new StorageError({ operation: "putObject", key, cause })
      }),

    getObject: (key) =>
      Effect.tryPromise({
        try: async () => {
          const res = await client.send(
            new GetObjectCommand({
              Bucket: config.bucket,
              Key: fullKey(key)
            })
          );
          if (!res.Body) {
            throw Object.assign(new Error("Empty body"), { name: "NoSuchKey" });
          }
          const bytes = await res.Body.transformToByteArray();
          return {
            data: new Uint8Array(bytes),
            contentType: res.ContentType ?? "application/octet-stream"
          };
        },
        catch: (cause) => {
          if (isNotFoundS3Error(cause)) {
            return new NotFoundError({ resource: "blob", id: key });
          }
          return new StorageError({ operation: "getObject", key, cause });
        }
      }),

    headObject: (key) =>
      Effect.tryPromise({
        try: async () => {
          try {
            const res = await client.send(
              new HeadObjectCommand({
                Bucket: config.bucket,
                Key: fullKey(key)
              })
            );
            return {
              bytes: res.ContentLength ?? 0,
              contentType: res.ContentType ?? "application/octet-stream"
            };
          } catch (err) {
            if (isNotFoundS3Error(err)) return null;
            throw err;
          }
        },
        catch: (cause) => new StorageError({ operation: "headObject", key, cause })
      }),

    listKeys: (keyPrefix) =>
      Effect.tryPromise({
        try: async () => {
          const out: string[] = [];
          let continuationToken: string | undefined;
          do {
            const res = await client.send(
              new ListObjectsV2Command({
                Bucket: config.bucket,
                Prefix: fullKey(keyPrefix),
                ContinuationToken: continuationToken
              })
            );
            for (const item of res.Contents ?? []) {
              if (item.Key) out.push(stripPrefix(item.Key));
            }
            continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
          } while (continuationToken);
          return out.sort();
        },
        catch: (cause) => new StorageError({ operation: "listKeys", key: keyPrefix, cause })
      }),

    deletePrefix: (keyPrefix) =>
      Effect.tryPromise({
        try: async () => {
          let continuationToken: string | undefined;
          do {
            const res = await client.send(
              new ListObjectsV2Command({
                Bucket: config.bucket,
                Prefix: fullKey(keyPrefix),
                ContinuationToken: continuationToken
              })
            );
            const objects = (res.Contents ?? [])
              .map((c) => c.Key)
              .filter((k): k is string => Boolean(k))
              .map((Key) => ({ Key }));
            if (objects.length > 0) {
              await client.send(
                new DeleteObjectsCommand({
                  Bucket: config.bucket,
                  Delete: { Objects: objects, Quiet: true }
                })
              );
            }
            continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
          } while (continuationToken);
        },
        catch: (cause) => new StorageError({ operation: "deletePrefix", key: keyPrefix, cause })
      }),

    healthCheck: () =>
      Effect.tryPromise({
        try: async () => {
          await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
        },
        catch: (cause) => new StorageError({ operation: "healthCheck", cause })
      })
  };
}

export const S3ArtifactStoreLive = (config: S3StorageConfig) =>
  Layer.succeed(ArtifactStore, makeS3ArtifactStore(config));
