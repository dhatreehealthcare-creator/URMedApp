/**
 * Private document storage on Amazon S3, shaped like the R2 bucket the document
 * routes already use (put, get, delete). Requests are signed with AWS Signature
 * Version 4 using Web Crypto, so no AWS library is needed in the Worker.
 */
export type S3Config = {
  bucket?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
};

const encoder = new TextEncoder();
const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (data: BufferSource) => hex(await crypto.subtle.digest("SHA-256", data));

async function hmac(key: BufferSource, message: string) {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, encoder.encode(message));
}

/** Encodes each part of an object key the way S3 expects, keeping the slashes. */
export const encodeKey = (key: string) => key.split("/")
  .map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
  .join("/");

export async function signS3Request(input: {
  method: string;
  url: URL;
  headers?: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  now?: Date;
}) {
  const stamp = (input.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = stamp.slice(0, 8);
  const headers: Record<string, string> = {
    ...input.headers,
    host: input.url.host,
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": stamp,
  };
  const sorted = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signedHeaders = sorted.map(([name]) => name).join(";");
  const canonical = [input.method, input.url.pathname, "", sorted.map(([name, value]) => `${name}:${value}\n`).join(""), signedHeaders, input.payloadHash].join("\n");
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, await sha256(encoder.encode(canonical))].join("\n");
  let key: ArrayBuffer = await hmac(encoder.encode(`AWS4${input.secretAccessKey}`), date);
  for (const part of [input.region, "s3", "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  const { host: _host, ...sendable } = headers;
  void _host;
  return { ...sendable, Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}` };
}

/** HTTP headers may only carry plain ASCII. */
const plain = (value: string) => value.replace(/[^\x20-\x7e]/g, "_");

export function s3Storage(config: S3Config): R2Bucket {
  const { bucket, region, accessKeyId, secretAccessKey } = config;
  if (!bucket || !region || !accessKeyId || !secretAccessKey) {
    throw new Error("Medby secure document storage is unavailable");
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) {
    throw new Error("Medby secure document storage is misconfigured");
  }
  const send = async (method: string, key: string, body?: ArrayBuffer, extra: Record<string, string> = {}) => {
    const url = new URL(`https://${bucket}.s3.${region}.amazonaws.com/${encodeKey(key)}`);
    const headers = await signS3Request({ method, url, headers: extra, payloadHash: await sha256(body ?? new ArrayBuffer(0)), region, accessKeyId, secretAccessKey });
    return fetch(url, { method, headers, body });
  };

  return {
    async put(key: string, body: ArrayBuffer, options?: R2PutOptions) {
      const metadata = options?.httpMetadata as { contentType?: string; contentDisposition?: string } | undefined;
      const headers: Record<string, string> = {
        "content-type": metadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, no-store",
        // Encrypted on Amazon's disks.
        "x-amz-server-side-encryption": "AES256",
      };
      if (metadata?.contentDisposition) headers["content-disposition"] = plain(metadata.contentDisposition);
      for (const [name, value] of Object.entries(options?.customMetadata ?? {})) {
        headers[`x-amz-meta-${name.toLowerCase()}`] = plain(value);
      }
      const response = await send("PUT", key, body, headers);
      if (!response.ok) throw new Error("Medby secure document upload failed");
      return {};
    },
    async get(key: string) {
      const response = await send("GET", key);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Medby secure document download failed");
      return { body: response.body } as R2ObjectBody;
    },
    async delete(key: string) {
      const response = await send("DELETE", key);
      if (!response.ok && response.status !== 404) throw new Error("Medby secure document deletion failed");
    },
  } as unknown as R2Bucket;
}
