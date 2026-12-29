import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import sharp from "sharp";
import { normalizeImageBuffer } from "@/lib/image-validation.mjs";
import { assertAllowedStagingObjectKey, assertStagingS3Config } from "@/lib/staging-config-core.mjs";
import { assertLocalIntegrationAppConfig, LOCAL_INTEGRATION_S3 } from "@/lib/local-integration-config-core.mjs";

export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
export const MAX_TRIP_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const MAX_UPLOAD_SECONDS = 300;

export type ImageInputType = "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif";
export type ImageType = "image/jpeg" | "image/png" | "image/webp";
export type ImageVariant = "thumbnail" | "full";

export interface ObjectStorageAdapter {
  isConfigured(): boolean;
  createImageUpload(key: string, contentType: ImageInputType, maxBytes?: number): Promise<{ url: string; fields: Record<string, string> } | null>;
  validateAndPromoteImage(sourceKey: string, destinationKey: string, maxBytes?: number): Promise<{ size: number; contentType: ImageType; thumbnailKey: string | null; takenAt: string | null } | null>;
  deleteStoredImage(key: string): Promise<void>;
  createPrivateImageUrl(key: string, expiresIn?: number, download?: boolean): Promise<string | null>;
}

export function getObjectStorageConfig(env: NodeJS.ProcessEnv = process.env) {
  const staging = env.TWO_DEPLOYMENT_ENV === "staging";
  const localIntegration = env.TWO_DEPLOYMENT_ENV === "local-integration";
  if (localIntegration) assertLocalIntegrationAppConfig(env);
  const stageConfig = staging ? assertStagingS3Config(env) : null;
  const endpointValue = stageConfig?.endpoint ?? env.S3_ENDPOINT;
  const region = stageConfig?.region ?? env.S3_REGION;
  const bucket = stageConfig?.bucket ?? env.S3_BUCKET;
  const accessKeyId = stageConfig?.accessKeyId ?? env.S3_ACCESS_KEY_ID;
  const secretAccessKey = stageConfig?.secretAccessKey ?? env.S3_SECRET_ACCESS_KEY;
  if (!endpointValue || !region || !bucket || !/^[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])$/.test(bucket) || !accessKeyId || !secretAccessKey) {
    if (staging) throw new Error("Dedicated staging S3 settings are required.");
    return null;
  }
  let endpoint: URL;
  try { endpoint = new URL(endpointValue); } catch { return null; }
  const localEndpointAllowed = localIntegration && endpoint.origin === LOCAL_INTEGRATION_S3.endpoint && endpoint.pathname === "/";
  const timewebEndpointAllowed = endpoint.protocol === "https:" && endpoint.hostname === "s3.twcstorage.ru" &&
      (endpoint.port === "" || endpoint.port === "443") && region === "ru-1";
  if ((!localEndpointAllowed && !timewebEndpointAllowed) || endpoint.pathname !== "/" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (staging && !timewebEndpointAllowed)) {
    if (staging) throw new Error("Staging S3 endpoint or region is not permitted.");
    return null;
  }
  return { endpoint: endpoint.origin, region, bucket, accessKeyId, secretAccessKey };
}

let client: S3Client | null = null;
export async function chatObject(id:string, thumb:boolean, data?:Buffer|null) {
  const config=getObjectStorageConfig(), s3=getClient();
  if(!config||!s3||!/^([a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(id))throw Error();
  const target={Bucket:config.bucket,Key:"messaging/"+id+(thumb?"/thumb":"/body")};
  const options={abortSignal:AbortSignal.timeout(20000)};
  if(data===null){
    await s3.send(new DeleteObjectCommand(target),options);
    return;
  }
  if(data){
    await s3.send(new PutObjectCommand({...target,Body:data,ContentLength:data.length,ContentType:"application/octet-stream",CacheControl:"private, no-store"}),options);
    return;
  }
  const response=await s3.send(new GetObjectCommand(target),options);
  if(!response.Body)throw Error();
  const result=await readCappedBody(response.Body as AsyncIterable<Uint8Array>,9*1024*1024);
  if(!result)throw Error();
  return result;
}
function getClient(): S3Client | null {
  const config = getObjectStorageConfig();
  if (!config) return null;
  if (!client) {
    client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  }
  return client;
}

export function isObjectStorageConfigured(): boolean {
  return Boolean(getObjectStorageConfig());
}

/** Read-only dependency probe for the protected internal service diagnostics route. */
export async function verifyObjectStorageAccess(signal?: AbortSignal): Promise<void> {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  if (!config || !s3) throw new Error("Object storage is not configured.");
  await s3.send(new HeadBucketCommand({ Bucket: config.bucket }), { abortSignal: signal });
}

export async function createImageUpload(key: string, contentType: ImageInputType, maxBytes = MAX_IMAGE_BYTES) {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  if (!config || !s3 || !assertAllowedStagingObjectKey(key) || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_IMAGE_BYTES) return null;
  const post = await createPresignedPost(s3, {
    Bucket: config.bucket,
    Key: key,
    Expires: MAX_UPLOAD_SECONDS,
    Fields: { "Content-Type": contentType },
    Conditions: [
      ["content-length-range", 1, maxBytes],
      ["eq", "$Content-Type", contentType],
      ["eq", "$key", key],
    ],
  });
  return post;
}

async function readCappedBody(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      const destroyable = body as AsyncIterable<Uint8Array> & { destroy?: () => void };
      destroyable.destroy?.();
      return null;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

async function imageStage<T>(stage: string, operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (cause) {
    const error = new Error("Image processing stage failed.", { cause });
    error.name = "ImagePipelineError";
    Object.assign(error, { imageStage: stage });
    throw error;
  }
}

/** Read a bounded, ETag-pinned staging snapshot, fully decode and re-encode it, then store only normalized bytes. */
export async function validateAndPromoteImage(sourceKey: string, destinationKey: string, maxBytes = MAX_IMAGE_BYTES) {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  if (!config || !s3 || !assertAllowedStagingObjectKey(sourceKey) || !assertAllowedStagingObjectKey(destinationKey)
      || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_IMAGE_BYTES) return null;
  const head = await imageStage("read_source_head", () => s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: sourceKey })));
  const size = Number(head.ContentLength ?? 0);
  const declaredType = head.ContentType ?? "";
  const etag = head.ETag;
  if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes || !ALLOWED_IMAGE_TYPES.has(declaredType) || !etag) return null;

  const object = await imageStage("read_source_object", () => s3.send(new GetObjectCommand({
    Bucket: config.bucket,
    Key: sourceKey,
    Range: `bytes=0-${maxBytes - 1}`,
    IfMatch: etag,
  })));
  const fullSize = object.ContentRange?.match(/\/(\d+)$/u)?.[1];
  if (Number(object.ContentLength ?? 0) > maxBytes || (fullSize && Number(fullSize) !== size)) return null;
  if (!object.Body) return null;
  const input = await imageStage("read_source_object", () => readCappedBody(object.Body as AsyncIterable<Uint8Array>, maxBytes));
  if (!input || input.length !== size) return null;

  const contentType = declaredType as ImageInputType;
  const normalized = await imageStage("normalize_image", () => normalizeImageBuffer(input, contentType));
  if (!normalized) return null;
  const destinationMatch = /^couples\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/iu.exec(destinationKey);
  const thumbnailKey = destinationMatch ? `couples/${destinationMatch[1]}/thumbnails/${destinationMatch[2]}.webp` : null;
  if (thumbnailKey && !assertAllowedStagingObjectKey(thumbnailKey)) return null;
  const thumbnail = thumbnailKey ? await imageStage("create_thumbnail", () => sharp(normalized.body, { failOn: "error", limitInputPixels: 50_000_000, sequentialRead: true })
    .rotate().resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 78, effort: 4 }).toBuffer()) : null;
  if (thumbnail && (!thumbnail.length || thumbnail.length > 1024 * 1024)) return null;
  await imageStage("store_image", () => s3.send(new PutObjectCommand({ Bucket: config.bucket, Key: destinationKey, Body: normalized.body,
    ContentLength: normalized.body.length, ContentType: normalized.contentType, CacheControl: "private, no-store" })));
  if (thumbnailKey && thumbnail) await imageStage("store_image", () => s3.send(new PutObjectCommand({ Bucket: config.bucket, Key: thumbnailKey, Body: thumbnail,
    ContentLength: thumbnail.length, ContentType: "image/webp", CacheControl: "private, no-store" })));
  const verifiedFull = await imageStage("verify_stored_image", () => s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: destinationKey })));
  const verifiedThumbnail = thumbnailKey ? await imageStage("verify_stored_image", () => s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: thumbnailKey }))) : null;
  if (Number(verifiedFull.ContentLength) !== normalized.body.length || verifiedFull.ContentType !== normalized.contentType ||
      (thumbnailKey && (!verifiedThumbnail || Number(verifiedThumbnail.ContentLength) !== thumbnail?.length || verifiedThumbnail.ContentType !== "image/webp"))) {
    throw new Error("Normalized image storage verification failed.");
  }
  return { size: normalized.body.length, contentType: normalized.contentType, thumbnailKey, takenAt: normalized.takenAt };
}

export async function deleteStoredImage(key: string): Promise<void> {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  if (!config || !s3) throw new Error("Object storage is not configured.");
  if (!assertAllowedStagingObjectKey(key)) throw new Error("Object key is outside an allowed private storage prefix.");
  await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }), { abortSignal: AbortSignal.timeout(20_000) });
}

export async function putPrivateTripAttachment(key: string, body: Buffer, contentType: string): Promise<void> {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  const allowedTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
  if (key.startsWith("vehicles/")) allowedTypes.add("application/octet-stream");
  if (!config || !s3 || !assertAllowedStagingObjectKey(key) || !allowedTypes.has(contentType)
      || !Buffer.isBuffer(body) || body.length < 1 || body.length > MAX_TRIP_ATTACHMENT_BYTES) {
    throw new Error("Trip attachment is not valid for private storage.");
  }
  await imageStage("store_trip_attachment", () => s3.send(new PutObjectCommand({
    Bucket: config.bucket, Key: key, Body: body, ContentLength: body.length,
    ContentType: contentType, CacheControl: "private, no-store", ContentDisposition: "attachment",
  })));
  const stored = await imageStage("verify_trip_attachment", () => s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key })));
  if (Number(stored.ContentLength) !== body.length || stored.ContentType !== contentType) {
    throw new Error("Trip attachment storage verification failed.");
  }
}

export function getPrivateTripAttachment(key:string) {
  return readPrivateObject(key,MAX_TRIP_ATTACHMENT_BYTES);
}

export async function getPrivatePhoto(key:string) {
  const stored=await readPrivateObject(key,MAX_IMAGE_BYTES);
  return stored && ALLOWED_IMAGE_TYPES.has(stored.contentType) ? stored : null;
}

async function readPrivateObject(key:string,limit:number): Promise<{ body: Buffer; contentType: string; size: number } | null> {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  if (!config || !s3 || !assertAllowedStagingObjectKey(key)) return null;
  const head = await imageStage("read_trip_attachment_head", () => s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key })));
  const size = Number(head.ContentLength ?? 0);
  const contentType = head.ContentType ?? "";
  if (!Number.isSafeInteger(size) || size < 1 || size > limit
      || (!(key.startsWith("vehicles/") && contentType === "application/octet-stream") && !["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"].includes(contentType))) return null;
  const object = await imageStage("read_trip_attachment", () => s3.send(new GetObjectCommand({ Bucket: config.bucket, Key: key })));
  if (!object.Body) return null;
  const body = await imageStage("read_trip_attachment", () => readCappedBody(object.Body as AsyncIterable<Uint8Array>, size));
  if (!body || body.length !== size) return null;
  return { body, contentType, size };
}

export async function createPrivateImageUrl(key: string, expiresIn = 60, download = false): Promise<string | null> {
  const config = getObjectStorageConfig();
  const s3 = getClient();
  if (!config || !s3 || !assertAllowedStagingObjectKey(key)) return null;
  return getSignedUrl(s3, new GetObjectCommand({
    Bucket: config.bucket,
    Key: key,
    ...(download ? { ResponseContentDisposition: "attachment; filename=\"two-memory.jpg\"" } : {}),
  }), { expiresIn });
}

/** Provider boundary: route handlers depend on this contract, backed by Timeweb's S3 API. */
export const objectStorage: ObjectStorageAdapter = {
  isConfigured: isObjectStorageConfigured,
  createImageUpload,
  validateAndPromoteImage,
  deleteStoredImage,
  createPrivateImageUrl,
};
