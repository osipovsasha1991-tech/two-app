import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Only report fixed categories and counts. Even proxy errors can include headers and signed URLs.
const markers = {
  upstreamDns: /lookup app\b/i,
  refused: /connection refused/i,
  timeout: /timed out|timeout/i,
  badGateway: /"status":\s*502\b/,
  tlsError: /certificate verify failed|tls handshake error|unknown authority/i,
  ready: /ready in|ready to accept connections/i,
  failure: /error|fatal|failed/i,
};

export function summarizeLogs(logs) {
  const lines = logs.split("\n");
  return Object.entries(markers).map(([name, pattern]) =>
    `${name}=${lines.filter((line) => pattern.test(line)).length}`).join(" ");
}

function compose(...args) {
  return spawnSync("docker", ["compose", "-f", "docker-compose.integration.yml", "--env-file", ".env.integration.local", ...args],
    { timeout: 10_000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const service of ["app", "caddy", "postgres", "rustfs", "mailpit", "push-sink"]) {
    const ps = compose("ps", "--all", "--format", "{{.State}} {{.Health}}", service);
    const state = ps.stdout?.trim();
    const status = ps.status !== 0 ? "unavailable" : !state ? "absent"
      : /^(running|created|restarting|exited|dead|paused)( (healthy|unhealthy|starting))?$/.test(state) ? state : "unknown";
    const logs = compose("logs", "--no-color", "--no-log-prefix", "--tail", "150", service);
    console.info(`[LOCAL_CI] ${service} ${status} ${logs.status === 0 ? summarizeLogs(logs.stdout) : "logs unavailable"}`);
  }
}
