import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseImageFailure, imageFailureMessage } from "../src/lib/image-diagnostics.mjs";

test("image diagnostics classify nested transport, S3 and PostgreSQL errors", () => {
  const dns = new Error("dns details and credentials must not be logged", { cause: Object.assign(new Error("nested"), { code: "ENOTFOUND" }) });
  assert.deepEqual(diagnoseImageFailure(dns, "read_pending_object", "81c70dea-6f88-474c-a0f3-ef1957c9c965"), {
    requestId: "81c70dea-6f88-474c-a0f3-ef1957c9c965", stage: "read_pending_object", category: "dns",
    errorType: "Error", transportCode: "ENOTFOUND",
  });

  const s3 = Object.assign(new Error("private endpoint data"), { name: "S3ServiceException", $metadata: { httpStatusCode: 403 } });
  assert.equal(diagnoseImageFailure(s3, "store_image", "81c70dea-6f88-474c-a0f3-ef1957c9c965").category, "storage_authorization");
  const db = Object.assign(new Error("email and SQL text"), { code: "42501", constraint: "photo_owner_check" });
  assert.deepEqual(diagnoseImageFailure(db, "persist_metadata", "81c70dea-6f88-474c-a0f3-ef1957c9c965"), {
    requestId: "81c70dea-6f88-474c-a0f3-ef1957c9c965", stage: "persist_metadata", category: "database",
    errorType: "Error", pgCode: "42501", constraint: "photo_owner_check",
  });
});

test("AggregateError diagnostics inspect nested causes without exposing exception contents", () => {
  const secretText = "password=private token=sensitive signed=https://private.invalid";
  const tlsCause = Object.assign(new Error(secretText), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
  const aggregate = new AggregateError([new Error("wrapped", { cause: tlsCause })], secretText, { cause: new Error(secretText) });
  const diagnostic = diagnoseImageFailure(aggregate, "create_thumbnail", "81c70dea-6f88-474c-a0f3-ef1957c9c965");
  const serialized = JSON.stringify(diagnostic);
  assert.equal(diagnostic.category, "tls");
  assert.equal(diagnostic.transportCode, "ERR_TLS_CERT_ALTNAME_INVALID");
  assert.doesNotMatch(serialized, /password|private|sensitive|signed/iu);
  assert.equal(Object.hasOwn(diagnostic, "message"), false);
  assert.equal(Object.hasOwn(diagnostic, "stack"), false);
});

test("known S3 credential and signature errors map to safe user messages", () => {
  const invalidKey = Object.assign(new Error("secret"), { name: "InvalidAccessKeyId", $metadata: { httpStatusCode: 403 } });
  const signature = Object.assign(new Error("secret"), { name: "SignatureDoesNotMatch", $metadata: { httpStatusCode: 400 } });
  assert.equal(diagnoseImageFailure(invalidKey, "store_image", "81c70dea-6f88-474c-a0f3-ef1957c9c965").category, "storage_authentication");
  assert.equal(diagnoseImageFailure(signature, "store_image", "81c70dea-6f88-474c-a0f3-ef1957c9c965").category, "storage_signature");
  assert.match(imageFailureMessage("database"), /сохранить его в TWO/u);
  assert.doesNotMatch(imageFailureMessage("storage_authorization"), /ключ|парол|токен/iu);
});

test("photo metadata diagnostics identify the exact insert that failed without exposing SQL data", () => {
  const error = Object.assign(new Error("user email, SQL values and token must stay private"), {
    code: "42501", constraint: "photo_visibility_policy", schema: "public", table: "couple_album_photos", routine: "ExecWithCheckOptions",
  });
  const diagnostic = diagnoseImageFailure(error, "persist_album_link", "81c70dea-6f88-474c-a0f3-ef1957c9c965", {
    userMatches: true, coupleMatches: false,
  });
  assert.equal(diagnostic.stage, "persist_album_link");
  assert.equal(diagnostic.pgCode, "42501");
  assert.equal(diagnostic.constraint, "photo_visibility_policy");
  assert.deepEqual(diagnostic.databaseObject, { schema: "public", table: "couple_album_photos", routine: "ExecWithCheckOptions" });
  assert.deepEqual(diagnostic.rlsContext, { userMatches: true, coupleMatches: false });
  assert.doesNotMatch(JSON.stringify(diagnostic), /email|SQL values|token/iu);
});

test("unsafe PostgreSQL object fields and request identities are excluded from photo diagnostics", () => {
  const error = Object.assign(new Error("private details"), {
    code: "42501", schema: "private schema", table: "users@example.test", routine: "select * from users",
  });
  const diagnostic = diagnoseImageFailure(error, "persist_photo_row", "81c70dea-6f88-474c-a0f3-ef1957c9c965", {
    userMatches: true, coupleMatches: true, userId: "sensitive-user-id", coupleId: "sensitive-couple-id",
  });
  assert.equal(Object.hasOwn(diagnostic, "databaseObject"), false);
  assert.deepEqual(diagnostic.rlsContext, { userMatches: true, coupleMatches: true });
  assert.doesNotMatch(JSON.stringify(diagnostic), /private details|sensitive-user-id|sensitive-couple-id|example\.test/iu);
});

test("pending object cleanup diagnostics identify its separate database write stage", () => {
  const error = Object.assign(new Error("private SQL and pending object key"), { code: "42501" });
  const diagnostic = diagnoseImageFailure(error, "enqueue_pending_photo_cleanup", "81c70dea-6f88-474c-a0f3-ef1957c9c965");
  assert.equal(diagnostic.stage, "enqueue_pending_photo_cleanup");
  assert.equal(diagnostic.pgCode, "42501");
  assert.doesNotMatch(JSON.stringify(diagnostic), /private|pending object|SQL/iu);
});
