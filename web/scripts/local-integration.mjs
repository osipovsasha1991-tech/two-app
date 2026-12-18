import { randomBytes, randomInt } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { isIPv4, isIPv6 } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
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
  postgres: [],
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

const fixtureServices = ["postgres", "rustfs", "rustfs-data-init", "mailpit", "caddy", "caddy-ca-export", "test-runner"];
const containerId = /^[a-f0-9]{12,64}$/;
const exitCode = n => Number.isInteger(n) && n >= 0 && n <= 255 ? n : "unknown";
const dockerOptions = { encoding: "utf8", windowsHide: true, stdio: "pipe", maxBuffer: 4 * 1024 * 1024 };

// Neither Docker stderr nor the resolved configuration is safe to put into a support log.
function diagnosticCategory(text) {
  const cases = [
    [/no space left|enospc|disk quota/i, "disk-full"],
    [/out of memory|oomkill|cannot allocate memory/i, "memory"],
    [/address pools|non-overlapping|pool overlaps|no available.*subnet|subnet overlaps/i, "network-pool"],
    [/gateway.mode|invalid gateway|invalid pool|invalid subnet|invalid.*ipam/i, "network-config"],
    [/port is already allocated|ports are not available|address already in use/i, "port-busy"],
    [/no such image|not present locally|pull access denied|image .*not found|manifest unknown/i, "image-missing"],
    [/executable file not found|bad interpreter|exec .*\.sh: no such file|exec format error|\^M|\\r: not found/i, "entrypoint"],
    [/mounts? denied|mount config|failed to mount|bind source path|not a directory/i, "mount"],
    [/permission denied|access is denied|operation not permitted|read.only file system/i, "permissions"],
    [/unknown flag|unknown shorthand|unknown option|unsupported (?:config|attribute)|invalid interpolation/i, "compose-option"],
    [/already in use|already exists|conflict\b/i, "conflict"],
    [/could not translate|no such host|temporary failure in name resolution|enotfound|eai_again/i, "dns"],
    [/certificate|tls handshake|x509:/i, "tls"],
    [/daemon is not running|connect to the docker daemon|dockerdesktoplinuxengine|error during connect/i, "engine"],
    [/connection refused|econnrefused|econnreset|network is unreachable/i, "connection"],
    [/network .*not found|failed to create network|failed to set up container networking/i, "network"],
    [/no such service|no such container|service .*not running|no container found/i, "service-missing"],
    [/unhealthy|healthcheck failed|health check failed/i, "unhealthy"],
    [/context deadline|timed?\s*out|timeout|etimedout/i, "timeout"],
    [/dependency .*failed|failed to complete/i, "dependency"],
    [/invalid permissions|initdb: error|postgres.*fatal|database files are incompatible/i, "postgres-init"],
    [/no such file|cannot find the file|enoent/i, "file-missing"],
    [/exited|is not running/i, "exited"],
  ];
  return cases.find(([pattern]) => pattern.test(text))?.[1] ?? "unknown";
}

function checkedOutput(action, result) {
  if (result.error || result.status !== 0) {
    const reason = diagnosticCategory([result.error?.code, result.stderr, result.stdout].join("\n"));
    console.info(`[FIXTURE_DIAG] action=${action} exit=${exitCode(result.status)} reason=${reason}`);
    throw Object.assign(new Error(`Isolated Compose step failed (${action}).`), { action, reason });
  }
  return (result.stdout ?? "").trim();
}

function localPostgresImage(run) {
  // Reuse only the image of the healthy local service. All data, keys and networks stay separate.
  console.info("[LOCAL_FIXTURE] START image");
  const read = args => checkedOutput("image", run("docker", args, { ...dockerOptions, timeout: 30000 }));
  const id = read(["compose", "-f", COMPOSE_FILE, "--env-file", ENV_FILE, "ps", "-q", "postgres"]);
  if (!containerId.test(id)) throw new Error("Local PostgreSQL container missing or ambiguous. Run npm run local:up first.");
  const format = "{{.Config.Image}}|{{.Image}}|{{.State.Status}}|{{.State.Health.Status}}";
  const [image, digest, state, health] = read(["inspect", "--type", "container", "--format", format, id]).split("|");
  if (state !== "running" || health !== "healthy") throw new Error("Local PostgreSQL is not healthy.");
  if (!/^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?$/.test(image) || !/^sha256:[a-f0-9]{64}$/.test(digest) ||
      read(["image", "inspect", "--format", "{{.Id}}", image]) !== digest) {
    throw new Error("Local PostgreSQL image verification failed.");
  }
  return { image, digest, sourceId: id };
}

function fixtureDiagnostics(run, base) {
  const read = args => run("docker", args, { ...dockerOptions, timeout: 10000 });
  const result = read([...base, "ps", "--all", "--format", "json"]);
  const raw = result.stdout?.trim();
  if (result.status !== 0 || !raw) {
    console.info("[FIXTURE_DIAG] containers=" + (result.status === 0 ? "none" : "unavailable"));
    return;
  }
  const rows = raw.startsWith("[") ? JSON.parse(raw) : raw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  for (const row of rows) {
    if (!fixtureServices.includes(row?.Service)) continue;
    const state = /^(created|running|restarting|paused|removing|exited|dead)$/.test(row.State) ? row.State : "unknown";
    const health = /^(starting|healthy|unhealthy)$/.test(row.Health) ? row.Health : "none";
    let details = "";
    if (containerId.test(row.ID) && health !== "healthy") {
      const probe = read(["inspect", "--type", "container", "--format", "{{.State.OOMKilled}}|{{.State.Error}}", row.ID]);
      const [oom, error] = (probe.stdout ?? "").split("|");
      const logs = read(["logs", "--tail", "70", row.ID]);
      const reason = diagnosticCategory([error, logs.stdout, logs.stderr].join("\n"));
      details = ` oom=${/^(true|false)$/.test(oom) ? oom : "unknown"} reason=${reason}`;
    }
    console.info(`[FIXTURE_DIAG] service=${row.Service} state=${state} health=${health} exit=${exitCode(row.ExitCode)}${details}`);
  }
}

const gatewayMode = "com.docker.network.bridge.gateway_mode_ipv4";
const subnetSize = 16; // /28 for four running services and sequential one-off jobs.
const noNetwork = () => new Error("Cannot verify Docker network inventory.");
function bounds(cidr) {
  const [addr, bits, ...other] = String(cidr).split("/");
  if (!isIPv4(addr) || !/^([0-9]|[12][0-9]|3[0-2])$/.test(bits) || other.length) throw noNetwork();
  const number = addr.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
  const size = 2 ** (32 - Number(bits));
  const first = Math.floor(number / size) * size;
  return [first, first + size - 1];
}

// Skip whole intervals, including wider VPN/LAN prefixes and narrower reserved blocks.
export function chooseFixtureSubnet(occupied) {
  const ranges = occupied.map(bounds).sort(([a], [b]) => a - b);
  for (const pool of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]) {
    const [low, high] = bounds(pool);
    const pivot = low + randomInt((high + 1 - low) / subnetSize) * subnetSize;
    for (const [start, end] of [[pivot, high], [low, pivot - 1]]) {
      let candidate = start;
      for (const [first, last] of ranges) {
        if (first >= candidate + subnetSize) break;
        if (last >= candidate) candidate = Math.ceil((last + 1) / subnetSize) * subnetSize;
      }
      if (candidate + subnetSize - 1 <= end) {
        return [24, 16, 8, 0].map(shift => (candidate >>> shift) & 255).join(".") + "/28";
      }
    }
  }
  throw new Error("No free private subnet for isolated tests.");
}

function fixtureNetwork(run, excluded, interfaces) {
  console.info("[LOCAL_FIXTURE] START network");
  const read = args => checkedOutput("network", run("docker", args, { ...dockerOptions, timeout: 30000 }));
  const engine = read(["version", "--format", "{{.Server.Version}}"]).match(/^(\d+)\./);
  if (!engine) throw noNetwork();
  // Only inspect allocation ranges. Never print addresses, names or container metadata.
  const ids = read(["network", "ls", "-q", "--no-trunc"]).split(/\s+/);
  if (ids.some(id => !/^[a-z0-9]{12,64}$/i.test(id))) throw noNetwork();
  const occupied = [...excluded];
  for (let i = 0; i < ids.length; i += 64) {
    const batch = ids.slice(i, i + 64);
    const lines = read(["network", "inspect", "--format", "{{json .IPAM.Config}}", ...batch]).split(/\r?\n/);
    if (lines.length !== batch.length) throw noNetwork();
    for (const line of lines) {
      let configs;
      try { configs = JSON.parse(line) ?? []; } catch { throw noNetwork(); }
      if (!Array.isArray(configs)) throw noNetwork();
      for (const item of configs) {
        const subnet = item?.Subnet;
        if (!subnet || isIPv6(String(subnet).split("/")[0])) continue;
        occupied.push(subnet);
      }
    }
  }
  let adapters;
  try { adapters = interfaces(); } catch { throw new Error("Cannot verify host network interfaces."); }
  for (const entry of Object.values(adapters).flat()) {
    if (entry?.family === "IPv4" && entry.cidr) occupied.push(entry.cidr);
  }
  const subnet = chooseFixtureSubnet(occupied);
  const isolated = Number(engine[1]) >= 28;
  console.info(`[LOCAL_FIXTURE] NETWORK private-28 mode=${isolated ? "isolated" : "internal"} attempt=${excluded.length + 1}`);
  return { subnet, isolated };
}

function checkNetwork(model, project, { subnet, isolated }) {
  const net = model?.networks?.["two-integration"];
  const opts = net?.driver_opts ?? {};
  const ipam = net?.ipam;
  const cfg = ipam?.config?.[0];
  return net?.name === project + "-two-integration" && Object.keys(model.networks).length === 1 &&
    net.driver === "bridge" && net.internal === true && !net.external &&
    Object.keys(opts).length === (isolated ? 1 : 0) && (!isolated || opts[gatewayMode] === "isolated") &&
    (!ipam?.driver || ipam.driver === "default") && !Object.keys(ipam?.options ?? {}).length &&
    ipam?.config?.length === 1 && cfg?.subnet === subnet && !cfg.gateway && !cfg.ip_range &&
    !Object.keys(cfg.aux_addresses ?? {}).length &&
    Object.values(model.services ?? {}).every(s => Object.hasOwn(s.networks ?? {}, "two-integration") &&
      Object.keys(s.networks).length === 1) &&
    model.services?.caddy?.networks?.["two-integration"]?.aliases?.includes("two.test");
}

// The integration worker drains global queues, including expired uploads and chat files.
// Only this step gets fresh services. The later init/state/app/smoke/E2E steps keep the normal volumes.
export function runIsolatedIntegration(suites, run = spawnSync, interfaces = networkInterfaces) {
  const source = localPostgresImage(run);
  const excluded = [];
  for (;;) {
    const network = fixtureNetwork(run, excluded, interfaces);
    try {
      return runFixture(suites, run, source, network);
    } catch (error) {
      // A concurrent project may have reserved the subnet after inspection. Retry only
      // initial IP allocation, after verified cleanup. Never retry a test or a failed cleanup.
      if (error.action !== "postgres" || error.reason !== "network-pool" || excluded.length >= 2) throw error;
      excluded.push(network.subnet);
      console.info("[LOCAL_FIXTURE] RETRY network");
    }
  }
}

function runFixture(suites, run, { image, digest, sourceId }, network) {
  const project = "two-check-" + randomBytes(12).toString("hex");
  const volumes = ["postgres-data", "postgres-private-tls", "postgres-public-ca", "rustfs-data",
    "mailpit-data", "caddy-data", "caddy-config", "caddy-public-ca"];
  const named = keys => keys.map(key => `  ${key}: {name: ${project}-${key}}`).join("\n");
  // The main Compose file fixes physical names. Changing -p alone would share the live queues.
  const overlay = `services:
  postgres:
    image: "${image}"
    build: !reset null
    pull_policy: never
    restart: "no"
    ports: !reset []
  rustfs:
    restart: "no"
  caddy:
    networks: !override {two-integration: {aliases: [two.test]}}
    restart: "no"
    ports: !reset []
  mailpit:
    networks: !override {two-integration: {}}
    restart: "no"
    ports: !reset []
  app:
    networks: !override {two-integration: {}}
    ports: !reset []
networks: !override
  two-integration:
    name: ${project}-two-integration
    driver: bridge
    internal: true
    ${network.isolated ? `driver_opts: {${gatewayMode}: isolated}` : ""}
    ipam:
      config:
        - subnet: "${network.subnet}"
volumes:
${named(volumes)}
`;
  const dir = mkdtempSync(path.join(tmpdir(), "two-local-check-"));
  const file = path.join(dir, "override.yml");
  const base = ["compose", "-p", project, "-f", COMPOSE_FILE, "-f", file, "--env-file", ENV_FILE];
  const compose = (action, args) => {
    console.info(`[LOCAL_FIXTURE] START ${action}`);
    const stream = ["storage", "tests", "ledger"].includes(action);
    const result = run("docker", [...base, ...args], {
      ...dockerOptions, cwd: process.cwd(), stdio: stream ? ["ignore", "inherit", "inherit"] : "pipe",
    });
    return checkedOutput(action, result);
  };
  const verify = () => {
    // The resolved configuration may contain secrets. Never print it, including parser errors.
    const raw = compose("config", ["--profile", "tools", "config", "--format", "json"]);
    let model;
    try { model = JSON.parse(raw); } catch { throw new Error("Cannot verify isolated Compose configuration."); }
    const clean = (group, keys) => Object.keys(group ?? {}).length === keys.length &&
      keys.every(key => group[key]?.name === project + "-" + key && !group[key].external && !Object.keys(group[key].driver_opts ?? {}).length);
    const services = model?.services;
    if (model?.name !== project || !clean(model.volumes, volumes) || !checkNetwork(model, project, network) ||
        services?.postgres?.image !== image || services.postgres.build || services.postgres.pull_policy !== "never" ||
        Object.values(services).some(s => s.ports?.length || s.container_name || s.network_mode) ||
        fixtureServices.some(key =>
          !services[key] || services[key].volumes?.some(v => v.type === "volume"
            ? !volumes.includes(v.source) : v.type !== "bind" || !v.read_only))) {
      throw new Error("Isolation check failed. Refusing to use shared storage or publish ports.");
    }
  };

  let written = false;
  try {
    writeFileSync(file, overlay, { flag: "wx", mode: 0o600 });
    written = true;
    verify();
    console.info(`[LOCAL_FIXTURE] VERIFIED ${project}`);
    const oneOff = ["run", "--rm", "-T", "--interactive=false", "--pull", "never", "--no-deps"];
    const runner = [...oneOff, "test-runner", "node"];
    const start = service => compose(service, ["up", "-d", "--no-deps", "--no-build",
      "--pull", "never", "--wait", "--wait-timeout", "180", service]);
    try {
      // Start each dependency explicitly. Wait only for long-lived services and check both init exit codes.
      start("postgres");
      const id = compose("identity", ["ps", "-q", "postgres"]);
      if (!containerId.test(id) || id.startsWith(sourceId) || sourceId.startsWith(id) || checkedOutput("identity",
        run("docker", ["inspect", "--type", "container", "--format", "{{.Image}}", id], dockerOptions)) !== digest) {
        throw new Error("Isolated PostgreSQL image mismatch.");
      }
      compose("rustfs-data-init", [...oneOff, "rustfs-data-init"]);
      start("rustfs");
      start("mailpit");
      start("caddy");
      compose("caddy-ca-export", [...oneOff, "caddy-ca-export"]);
      compose("storage", [...runner, "scripts/local-s3-init.mjs"]);
      compose("tests", [...runner, "--test", ...suites]);
      compose("ledger", [...runner, "scripts/local-db-state.mjs"]);
    } catch (error) {
      // Capture state before cleanup removes the containers. Diagnostic errors do not hide the failure.
      try { fixtureDiagnostics(run, base); }
      catch { console.info("[FIXTURE_DIAG] containers=unavailable"); }
      throw error;
    } finally {
      verify();
      compose("cleanup", ["down", "--volumes"]);
      console.info("[LOCAL_FIXTURE] CLEANED");
    }
  } finally {
    if (written) unlinkSync(file);
    rmdirSync(dir);
  }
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
  if (mode === "postgres") return runIsolatedIntegration(["tests/integration/postgres.test.mjs"]);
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
        runIsolatedIntegration(["tests/*.test.mjs", ...suites]);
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
