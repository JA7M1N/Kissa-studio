import "server-only";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "./env";

/**
 * Private object storage (Cloudflare R2 via the S3 API). Files are never public: the browser
 * gets short-lived presigned URLs. Tests use memoryStorage().
 */
export interface ObjectStorage {
  presignPut(key: string, mime: string, bytes: number, ttlSeconds?: number): Promise<string>;
  presignGet(key: string, ttlSeconds?: number, downloadName?: string): Promise<string>;
  get(key: string): Promise<Buffer>;
  head(key: string): Promise<{ bytes: number } | null>;
  put(key: string, body: Buffer | Uint8Array | string, mime: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Signed URLs never live longer than an hour (Prompt 20 security rule). */
export const MAX_SIGNED_URL_SECONDS = 3600;
export function clampTtl(ttl: number): number {
  return Math.max(1, Math.min(MAX_SIGNED_URL_SECONDS, Math.floor(ttl)));
}

export function r2Storage(cfg = env()): ObjectStorage {
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.R2_ACCESS_KEY_ID, secretAccessKey: cfg.R2_SECRET_ACCESS_KEY },
  });
  const Bucket = cfg.R2_BUCKET;
  return {
    presignPut: (key, mime, bytes, ttl = 900) =>
      getSignedUrl(client, new PutObjectCommand({ Bucket, Key: key, ContentType: mime, ContentLength: bytes }), {
        expiresIn: clampTtl(ttl),
      }),
    presignGet: (key, ttl = 900, downloadName) =>
      getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket,
          Key: key,
          ResponseContentDisposition: downloadName
            ? `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`
            : undefined,
        }),
        { expiresIn: clampTtl(ttl) },
      ),
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      const bytes = await res.Body!.transformToByteArray();
      return Buffer.from(bytes);
    },
    async head(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { bytes: Number(res.ContentLength ?? 0) };
      } catch (err) {
        if ((err as { name?: string }).name === "NotFound") return null;
        throw err;
      }
    },
    async put(key, body, mime) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: mime }));
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
  };
}

/** In-memory storage for tests and local experiments. */
export function memoryStorage(): ObjectStorage & { objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    presignPut: async (key) => `memory://put/${key}`,
    presignGet: async (key) => `memory://get/${key}`,
    async get(key) {
      const b = objects.get(key);
      if (!b) throw new Error(`No object ${key}`);
      return b;
    },
    head: async (key) => (objects.has(key) ? { bytes: objects.get(key)!.length } : null),
    async put(key, body) {
      objects.set(key, Buffer.from(body));
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

let instance: ObjectStorage | undefined;
export function storage(): ObjectStorage {
  instance ??= r2Storage();
  return instance;
}

/** Storage keys are always namespaced by workspace. */
export function assetKey(workspaceId: string, area: string, assetId: string, filename: string): string {
  const safe = filename.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "_").slice(0, 120) || "file";
  return `ws/${workspaceId}/${area}/${assetId}/${safe}`;
}
