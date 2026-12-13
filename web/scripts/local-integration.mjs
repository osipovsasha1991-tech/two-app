import { spawnSync } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { createLocalIntegrationEnv } from "./local-env.mjs";

const COMPOSE_FILE = "docker-compose.integration.yml";
const ENV_FILE = ".env.integration.local";
const RESET_CONFIRMATION = "DELETE_ONLY_TWO332_LOCAL_TEST_VOLUMES";
const commands = Object.freeze({
  up: [["build", "app", "playwright"], ["up", "-d", "--wait", "--wait-timeout", "180", "postgres", "rustfs", "mailpit", "push-sink", "caddy"]],
  app: [["up", "-d", "--build", "--wait", "--wait-timeout", "180", "app"]],
  init: [["run", "--rm", "test-runner", "node", "scripts/local-db-init.mjs"]],
  state: [["run", "--rm", "test-runner", "node", "scripts/local-db-state.mjs"]],
  s3init: [["run", "--rm", "test-runner", "node", "scripts/local-s3-init.mjs"]],
  integration: [],
  readiness: [["run", "--rm", "test-runner", "node", "scripts/local-readiness.mjs"]],
  smoke: [["run", "--rm", "test-runner", "node", "--test", "tests/integration/api-smoke.test.mjs"]],
  postgres: [["run", "--rm", "test-runner", "npm", "run", "test:integration:postgres"]],
  s3: [["run", "--rm", "test-runner", "npm", "run", "test:integration:local-s3"]],
  mailpit: [["run", "--rm", "test-runner", "npm", "run", "test:integration:mailpit"]],
  e2e: [["run", "--rm", "playwright"]],
  "release-gate": [],
  stop: [["down", "--remove-orphans"]],
  reset: [["down", "--volumes", "--remove-orphans"]],
});

export function isLocalIntegrationMode(mode) {
  return Object.hasOwn(commands, mode);
}

function runCompose(args, { inherit = true } = {}) {
  const result = spawnSync("docker", ["compose", "-f", COMPOSE_FILE, "--env-file", ENV_FILE, ...args], {
    cwd: process.cwd(),
    stdio: inherit ? "inherit" : "pipe",
    windowsHide: true,
    encoding: "utf8",
  });
  if (result.error) throw new Error("Docker Compose could not be started.");
  if (result.status !== 0) throw new Error(`Docker Compose command failed with exit code ${result.status ?? "unknown"}.`);
}

async function ensureEnv() {
  try { await access(ENV_FILE); }
  catch { throw new Error("Local environment file is missing. Run npm run local:env first."); }
}

async function confirmReset() {
  if (!process.stdin.isTTY) throw new Error("Reset requires an interactive terminal and explicit confirmation.");
  process.stdout.write(`This removes only named volumes for the fixed ${COMPOSE_FILE} project. Type ${RESET_CONFIRMATION}: `);
  let answer = "";
  for await (const chunk of process.stdin) { answer += chunk; break; }
  if (answer.trim() !== RESET_CONFIRMATION) throw new Error("Local reset was cancelled; no volume was removed.");
}

export async function runLocalIntegration(mode) {
  if (mode === "env") return createLocalIntegrationEnv();
  if (!isLocalIntegrationMode(mode)) throw new Error("Choose one fixed local operation: env, up, app, init, state, s3init, integration, postgres, s3, mailpit, readiness, smoke, e2e, stop, reset, release-gate.");
  await ensureEnv();
  if (mode === "reset") await confirmReset();
  if (mode === "release-gate" || mode === "integration") {
    // Let PostgreSQL tests exercise the clean baseline before starting the supervisor.
    const steps = ["integration", "init", "state", "app", "readiness", "smoke"];
    if (mode === "release-gate") {
      steps.unshift("up", "s3init");
      steps.push("e2e");
    }
    for (const step of steps) {
      console.info(`[LOCAL_RELEASE_GATE] START ${step}`);
      if (step === "integration") {
        const suites = (await readdir("tests/integration"))
          .filter((name) => name.endsWith(".test.mjs") && name !== "api-smoke.test.mjs")
          .map((name) => `tests/integration/${name}`);
        runCompose(["run", "--rm", "test-runner", "node", "--test", "tests/*.test.mjs", ...suites]);
      } else {
        for (const args of commands[step]) runCompose(args);
      }
      console.info(`[LOCAL_RELEASE_GATE] PASS ${step}`);
    }
    return;
  }
  for (const args of commands[mode]) runCompose(args);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await runLocalIntegration(process.argv[2] ?? ""); }
  catch (error) {
    console.error(error instanceof Error ? error.message : "Local integration command failed.");
    process.exitCode = 1;
  }
}
