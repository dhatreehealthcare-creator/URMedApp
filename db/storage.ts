import { createClient } from "@supabase/supabase-js";
import { s3Storage, type S3Config } from "./s3-storage.ts";

type StagingStorageConfig = {
  provider: string;
  url?: string;
  secretKey?: string;
  bucket?: string;
  s3?: S3Config;
};

function stagingStorage(): R2Bucket {
  const config = (globalThis as typeof globalThis & { __URMED_DOCUMENT_STORAGE__?: StagingStorageConfig })
    .__URMED_DOCUMENT_STORAGE__;
  if (!config || config.provider !== "supabase" || !config.url || !config.secretKey || !config.bucket) {
    throw new Error("Medby secure document storage is unavailable");
  }
  const client = createClient(config.url, config.secretKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const bucket = client.storage.from(config.bucket);
  // The document routes use only put/get/delete. Keep their R2-shaped contract so
  // production R2 behavior and the existing authorization/rollback sequence stay intact.
  return {
    async put(key: string, body: ArrayBuffer, options?: R2PutOptions) {
      const { error } = await bucket.upload(key, body, {
        contentType: options?.httpMetadata?.contentType ?? "application/octet-stream",
        cacheControl: "0",
        upsert: false,
        metadata: options?.customMetadata,
      });
      if (error) throw new Error("Medby secure document upload failed");
      return {};
    },
    async get(key: string) {
      const { data, error } = await bucket.download(key);
      if (error) {
        if (String(error.statusCode) === "404") return null;
        throw new Error("Medby secure document download failed");
      }
      if (!data) return null;
      return { body: data.stream() } as R2ObjectBody;
    },
    async delete(key: string) {
      const { error } = await bucket.remove([key]);
      if (error) throw new Error("Medby secure document deletion failed");
    },
  } as unknown as R2Bucket;
}

export function getR2(): R2Bucket {
  const config = (globalThis as typeof globalThis & { __URMED_DOCUMENT_STORAGE__?: StagingStorageConfig })
    .__URMED_DOCUMENT_STORAGE__;
  if (config?.provider === "supabase") return stagingStorage();
  // Chosen explicitly: a missing setting fails rather than writing somewhere else.
  if (config?.provider === "s3") return s3Storage(config.s3 ?? {});
  if (config?.provider && config.provider !== "r2") {
    throw new Error("Medby secure document storage provider is invalid");
  }
  const bucket = (globalThis as typeof globalThis & { __URMED_R2__?: R2Bucket }).__URMED_R2__;
  if (!bucket) throw new Error("Medby secure document storage is unavailable");
  return bucket;
}
