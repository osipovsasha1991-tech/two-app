import { createHash, timingSafeEqual } from "node:crypto";
import { SignedDataVerifier, Environment } from "@apple/app-store-server-library";

// Public trust anchor from https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
const root = Buffer.from("MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==", "base64");
const bundle = "ru.only-two.app.staging";
const verifier = new SignedDataVerifier([root], true, Environment.SANDBOX, bundle);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;
const digest = (algorithm, value) => createHash(algorithm).update(value).digest();

export async function verifyGuest(body, signedData = verifier, now = Date.now()) {
  const { transaction, device, key } = body ?? {};
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/u.test(key) ||
      typeof device !== "string" || !uuid.test(device) ||
      typeof transaction !== "string" || transaction.length > 24000 ||
      !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(transaction)) return null;
  const proof = await signedData.verifyAndDecodeAppTransaction(transaction);
  const nonce = proof.deviceVerificationNonce;
  if (proof.receiptType !== "Sandbox" || proof.bundleId !== bundle ||
      (proof.appAppleId != null && proof.appAppleId !== 6849224130) ||
      typeof nonce !== "string" || !uuid.test(nonce) ||
      typeof proof.deviceVerification !== "string" ||
      !Number.isSafeInteger(proof.receiptCreationDate) ||
      proof.receiptCreationDate > now + 300000 || now - proof.receiptCreationDate > 90 * 86400000) return null;
  const signed = Buffer.from(proof.deviceVerification, "base64");
  const expected = digest("sha384", (nonce + device).toLowerCase());
  if (signed.length !== expected.length || !timingSafeEqual(signed, expected)) return null;

  // One identity per verified device. Never use a receipt alone as a login credential.
  const id = digest("sha256", "two-guest-v1:" + device.toLowerCase()).toString("hex");
  return { email: id + "@testflight.invalid", key };
}

export async function attachGuest(client, guest, hash, compare) {
  await client.query("BEGIN");
  try {
    const { email, key } = guest;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [email]);
    const found = await client.query("SELECT id, password_hash FROM users WHERE lower(email) = $1", [email]);
    let user = found.rows[0];
    const marker = "tf-guest:";
    if (user) {
      if (!user.password_hash.startsWith(marker) || !await compare(key, user.password_hash.slice(marker.length))) {
        await client.query("ROLLBACK");
        return null;
      }
    } else {
      const result = await client.query(
        "INSERT INTO users (email, password_hash, email_verified_at) VALUES ($1, $2, NOW()) RETURNING id",
        [email, marker + await hash(key)]);
      user = result.rows[0];
      await client.query("SELECT set_config('app.signup_user_id', $1, true)", [user.id]);
      await client.query("INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)", [user.id, "Гость"]);
    }
    await client.query("COMMIT");
    return user.id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
