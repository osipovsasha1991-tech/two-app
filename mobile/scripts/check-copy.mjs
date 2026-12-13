import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const target = "ios/App/App/";
const config = JSON.parse(readFileSync(target + "capacitor.config.json", "utf8"));
assert.equal(config.appId, "ru.only-two.app");
assert.equal(config.server?.url, undefined);
assert.equal(config.loggingBehavior, "none");
const files = readdirSync("dist", { recursive: true, withFileTypes: true }).filter(file => file.isFile());
assert.ok(files.some(file => file.name === "index.html"));
for (const file of files) {
  const local = file.parentPath + "/" + file.name;
  const copied = target + "public" + local.slice("dist".length);
  assert.ok(readFileSync(local).equals(readFileSync(copied)), "Outdated: " + copied);
}
console.log("Verified " + files.length + " local assets and iOS configuration.");
