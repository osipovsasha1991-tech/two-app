import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { verifyGuest, attachGuest } from "../src/lib/testflight-guest.mjs";
import bcrypt from "bcryptjs";
import pg from "pg";

const device = randomUUID();
const nonce = randomUUID();
const key = randomBytes(32).toString("hex");
const proof = { bundleId: "ru.only-two.app.staging", appAppleId: 6849224130, receiptType: "Sandbox",
  deviceVerificationNonce: nonce.toUpperCase(), receiptCreationDate: Date.now(),
  deviceVerification: createHash("sha384").update(nonce + device).digest("base64") };
const request = { device, key, transaction: "bad.signed.receipt" };
const fixture = (overrides = {}) => ({ verifyAndDecodeAppTransaction: async () => ({ ...proof, ...overrides }) });

test("reject forged signatures with the real Apple verifier", async () => {
  await assert.rejects(verifyGuest(request));
});
test("reject mismatched device, application, environment, age or key", async () => {
  for (const change of [{ bundleId:"other" }, {appAppleId:1}, {receiptType:"Production"},
    {receiptCreationDate:0}, {deviceVerification:""}, {deviceVerificationNonce:randomUUID()}]) {
    assert.equal(await verifyGuest(request, fixture(change)), null);
  }
  for (const change of [{ device: randomUUID() }, {key:"bad"}, {transaction:""}]) {
    assert.equal(await verifyGuest({...request,...change}, fixture()), null);
  }
});
test("use a stable pseudonym, not a device UUID, and no user-supplied email", async () => {
  const guest = await verifyGuest({...request,email:"ignored@example.com"},fixture());
  assert.match(guest.email,/^[0-9a-f]{64}@testflight\.invalid$/);
  assert.deepEqual(await verifyGuest({...request, device:device.toUpperCase()},fixture()),guest);
});
test("isolated PostgreSQL with RLS: concurrent enrolment, re-entry and separation", {
  skip: !process.env.TWO_GUEST_FIXTURE_PORT
}, async () => {
  const pool = new pg.Pool({host:"127.0.0.1",port:Number(process.env.TWO_GUEST_FIXTURE_PORT),
    user:"guest_test",database:"guest_test",ssl:false});
  async function enter(guest) {
    const client = await pool.connect();
    try {return await attachGuest(client,guest,k=>bcrypt.hash(k,4),bcrypt.compare);}
    finally {client.release();}
  }
  try {
    const guest = await verifyGuest(request,fixture());
    const [a,b] = await Promise.all([enter(guest),enter(guest)]);
    assert.ok(a);
    assert.equal(a,b);
    assert.equal(await enter({...guest,key:randomBytes(32).toString("hex")}),null);
    const other = await enter({email:randomBytes(32).toString("hex")+"@testflight.invalid",key});
    assert.notEqual(a,other);
    assert.equal(await enter(guest),a);
    const result = await pool.query("SELECT id FROM users WHERE email = $1",[guest.email]);
    assert.equal(result.rowCount,1);
  } finally {await pool.end();}
});
