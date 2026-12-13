const STAGES = new Set([
  "request_validation", "database_connect", "begin_transaction", "verify_upload_context", "create_upload", "read_pending_object", "read_source_head", "read_source_object", "normalize_image", "decode_image",
  "create_thumbnail", "store_image", "verify_stored_image", "persist_metadata", "verify_rls_context",
  "persist_photo_row", "persist_album_link", "persist_calendar_link", "delete_upload_row",
  "enqueue_pending_photo_cleanup", "commit_metadata", "remove_image", "unknown",
]);

const TRANSPORT_CATEGORIES = new Map([
  ["ENOTFOUND", "dns"], ["EAI_AGAIN", "dns"], ["ETIMEDOUT", "timeout"],
  ["ECONNREFUSED", "connection_refused"], ["ECONNRESET", "network"], ["ECONNABORTED", "network"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"], ["CERT_HAS_EXPIRED", "tls"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
]);
const SAFE_TRANSPORT_CODES = new Set(TRANSPORT_CATEGORIES.keys());
const SAFE_S3_CODES = new Set([
  "AccessDenied", "InvalidAccessKeyId", "InvalidToken", "ExpiredToken", "SignatureDoesNotMatch",
  "AuthorizationHeaderMalformed", "PermanentRedirect", "NoSuchBucket", "NoSuchKey", "SlowDown",
]);
const SAFE_ERROR_TYPES = new Set([
  "Error", "TypeError", "RangeError", "DatabaseError", "S3ServiceException", "TimeoutError",
  "AbortError", "CredentialsProviderError", "FetchError",
]);
const SAFE_DATABASE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/u;

function read(object, key) {
  try { return object?.[key]; } catch { return undefined; }
}

function errorGraph(root) {
  const queue = [root];
  const visited = new Set();
  const output = [];
  while (queue.length && output.length < 24) {
    const current = queue.shift();
    if (!current || (typeof current !== "object" && typeof current !== "function") || visited.has(current)) continue;
    visited.add(current);
    output.push(current);
    const cause = read(current, "cause");
    if (cause) queue.push(cause);
    const nested = read(current, "errors");
    if (Array.isArray(nested)) queue.push(...nested);
  }
  return output;
}

/** Return a log-safe summary. Never includes an exception message, stack, request, or response. */
export function diagnoseImageFailure(error, stage, requestId, rlsContext) {
  const errors = errorGraph(error);
  const stageValue = errors.map((item) => read(item, "imageStage")).find((value) => STAGES.has(value));
  const codes = errors.map((item) => read(item, "code")).filter((value) => typeof value === "string");
  const s3Codes = errors.flatMap((item) => [read(item, "Code"), read(item, "name")])
    .filter((value) => typeof value === "string" && SAFE_S3_CODES.has(value));
  const transportCode = codes.find((code) => SAFE_TRANSPORT_CODES.has(code));
  const pgCode = codes.find((code) => /^[0-9A-Z]{5}$/u.test(code));
  const s3Code = s3Codes[0];
  const statusValue = errors.map((item) => read(item, "$metadata")?.httpStatusCode ?? read(item, "statusCode") ?? read(item, "status"))
    .find((value) => Number.isInteger(value) && value >= 400 && value <= 599);
  const constraintValue = errors.map((item) => read(item, "constraint")).find((value) => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,62}$/u.test(value));
  const databaseFields = Object.fromEntries(["schema", "table", "routine"].flatMap((field) => {
    const value = errors.map((item) => read(item, field)).find((candidate) => typeof candidate === "string" && SAFE_DATABASE_IDENTIFIER.test(candidate));
    return value ? [[field, value]] : [];
  }));
  const typeValues = errors.map((item) => read(item, "name")).filter((value) => typeof value === "string" && SAFE_ERROR_TYPES.has(value));
  const typeValue = typeValues.find((value) => value !== "Error") ?? typeValues[0];

  let category = "unknown";
  if (transportCode) category = TRANSPORT_CATEGORIES.get(transportCode);
  else if (pgCode) category = "database";
  else if (s3Code === "InvalidAccessKeyId" || s3Code === "InvalidToken" || s3Code === "ExpiredToken") category = "storage_authentication";
  else if (s3Code === "SignatureDoesNotMatch") category = "storage_signature";
  else if (s3Code === "AccessDenied" || statusValue === 403) category = "storage_authorization";
  else if (s3Code === "AuthorizationHeaderMalformed" || s3Code === "PermanentRedirect") category = "storage_region";
  else if (s3Code === "NoSuchBucket" || statusValue === 404) category = "storage_endpoint";
  else if (s3Code || statusValue >= 500) category = "storage_service";
  else if (errors.some((item) => read(item, "name") === "CredentialsProviderError")) category = "storage_authentication";
  else if (["normalize_image", "create_thumbnail"].includes(stageValue ?? stage)) category = "image_processing";

  return {
    requestId: /^[0-9a-f-]{36}$/iu.test(String(requestId)) ? String(requestId) : "unknown",
    stage: stageValue ?? (STAGES.has(stage) ? stage : "unknown"),
    category,
    errorType: typeValue ?? "Error",
    ...(transportCode ? { transportCode } : {}),
    ...(pgCode ? { pgCode } : {}),
    ...(constraintValue ? { constraint: constraintValue } : {}),
    ...(pgCode && Object.keys(databaseFields).length ? { databaseObject: databaseFields } : {}),
    ...(pgCode && rlsContext && typeof rlsContext.userMatches === "boolean" && typeof rlsContext.coupleMatches === "boolean"
      ? { rlsContext: { userMatches: rlsContext.userMatches, coupleMatches: rlsContext.coupleMatches } }
      : {}),
    ...(s3Code ? { s3Code } : {}),
    ...(statusValue ? { httpStatusCode: statusValue } : {}),
  };
}

export function imageFailureMessage(category) {
  if (["dns", "timeout", "connection_refused", "network", "tls", "storage_service", "storage_endpoint"].includes(category)) {
    return "Хранилище фотографий временно недоступно. Проверьте соединение и повторите попытку.";
  }
  if (["storage_authentication", "storage_authorization", "storage_signature", "storage_region"].includes(category)) {
    return "Не удалось сохранить фотографию в хранилище. Обратитесь в поддержку приложения.";
  }
  if (category === "database") return "Изображение обработано, но не удалось сохранить его в TWO. Повторите попытку.";
  if (category === "image_processing") return "Не удалось обработать изображение. Выберите исходный JPEG, PNG, WebP, HEIC или HEIF.";
  return "Не удалось завершить загрузку фотографии. Повторите попытку.";
}
