import { randomUUID } from "node:crypto";
import { ALLOWED_IMAGE_TYPES, type ImageInputType } from "@/lib/object-storage";

export function newUploadId() { return randomUUID(); }
export function isImageType(value: unknown): value is ImageInputType {
  return typeof value === "string" && ALLOWED_IMAGE_TYPES.has(value);
}
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
