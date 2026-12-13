import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function keyring(env = process.env) {
  const version = Number(env.TWO_MESSAGING_KEY_VERSION ?? "1");
  const values = JSON.parse(env.TWO_MESSAGING_OLD_KEYS ?? "{}");
  if (!Number.isInteger(version) || version < 1 || version > 2147483647 ||
      !values || typeof values !== "object" || Array.isArray(values) || Object.hasOwn(values, version)) throw Error("key configuration");
  values[version] = env.TWO_MESSAGING_KEK;
  function get(id) {
    const value = values[id];
    if (typeof value !== "string" || !/^[\w-]{43}$/.test(value)) throw Error("key unavailable");
    const key = Buffer.from(value, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== value) throw Error("key unavailable");
    return key;
  }
  get(version);
  return { version, get };
}

function seal(key, aad, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

function open(key, aad, bytes) {
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0,12), { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12,-16)), cipher.final()]);
}

export function wrap(ring, chat, dek = randomBytes(32)) {
  return seal(ring.get(ring.version), "two:dek:1:"+chat+":"+ring.version, dek);
}
export function unwrap(ring, chat, version, wrapped) {
  return open(ring.get(version), "two:dek:1:"+chat+":"+version, wrapped);
}
export function encrypt(dek, chat, id, sender, seq, text) {
  return seal(dek, ["two","text",1,chat,id,sender,seq].join(":"), Buffer.from(text));
}
export function decrypt(dek, chat, id, sender, seq, sealed) {
  return open(dek, ["two","text",1,chat,id,sender,seq].join(":"), sealed).toString("utf8");
}
export function validText(text) {
  return typeof text === "string" && !!text.trim() && !/[\uD800-\uDFFF]/u.test(text)
    && !text.includes("\0") && Buffer.byteLength(text) <= 32000 && [...text].length <= 8000;
}
