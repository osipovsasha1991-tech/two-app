import { test } from "node:test";
import assert from "node:assert/strict";
import { deletionConfig, submitDeletion } from "../src/lib/account-deletion-core.mjs";

const config = deletionConfig({ ACCOUNT_DELETION_DAYS: "7", ACCOUNT_DELETION_INBOX: "ops@example.invalid" });
const userId = crypto.randomUUID();
const body = { confirm: true, days: 7, currentPassword: crypto.randomUUID() };
const base = { config, body, userId, verify: async () => true, deliver: () => assert.fail("Unexpected delivery") };

test("deletion requires a configured single recipient, confirmation and reauthentication", async () => {
  assert.equal(deletionConfig({}), null);
  assert.equal(deletionConfig({ ACCOUNT_DELETION_DAYS: "7", ACCOUNT_DELETION_INBOX: "ops@example.invalid,other@example.invalid" }), null);
  assert.equal((await submitDeletion({ ...base, config: null })).status, 503);
  assert.equal((await submitDeletion({ ...base, body: { ...body, confirm: false } })).status, 400);
  assert.equal((await submitDeletion({ ...base, body: { ...body, days: 8 } })).status, 400);
  assert.equal((await submitDeletion({ ...base, verify: async () => false })).status, 403);
});

test("only an accepted internal request gets a receipt, never a claim of erasure", async () => {
  assert.equal((await submitDeletion({ ...base, deliver: async () => ({ accepted: [] }) })).status, 503);
  const result = await submitDeletion({ ...base, body: { ...body, userId: "other", to: "other" }, deliver: async mail => {
    assert.equal(mail.to, config.inbox);
    assert.ok(mail.html.includes(userId) && !mail.html.includes(body.currentPassword));
    return { accepted: [config.inbox] };
  } });
  assert.deepEqual(result, { status: 202, days: 7, accepted: true });
});
