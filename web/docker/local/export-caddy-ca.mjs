import { chmod, copyFile, mkdir, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const source = "/source/caddy/pki/authorities/local/root.crt";
const destination = "/public/caddy-root.crt";
const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  try {
    const info = await stat(source);
    if (info.size > 0) {
      await mkdir("/public", { recursive: true });
      await copyFile(source, destination);
      await chmod(destination, 0o644);
      process.exit(0);
    }
  } catch { /* Caddy initializes its internal CA during startup. */ }
  await delay(250);
}
console.error("Local TLS public certificate was not initialized.");
process.exitCode = 1;
