import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chooseFixtureSubnet, runIsolatedIntegration as launchFixture } from "../scripts/local-integration.mjs";

const runIsolatedIntegration = (suites, run) => launchFixture(suites, run, () => ({
  lan: [{ family: "IPv4", cidr: "10.1.2.3/16" }, { family: "IPv6", cidr: "::1/128" }],
}));

const localTag = "two332-integration-postgres";
const localDigest = "sha256:" + "a".repeat(64);
const success = (stdout = "") => ({ status: 0, stdout });

function fixtureCompose({ mutate, failTests = false, failService, ps = "", image = localDigest,
  fresh = localDigest, target = "2".repeat(64), inventory, engine = "29.0.1", collisions = 0, failCleanup = false } = {}) {
  const calls = [];
  const run = (binary, args, options) => {
    assert.equal(binary, "docker");
    if (args[0] === "version") {
      assert.deepEqual(args, ["version", "--format", "{{.Server.Version}}"]);
      return success(engine);
    }
    if (args[0] === "network") {
      const ids = ["4".repeat(64), "5".repeat(64), "6".repeat(64)];
      if (args[1] === "ls") {
        assert.deepEqual(args, ["network", "ls", "-q", "--no-trunc"]);
        return success(ids.join("\r\n"));
      }
      assert.equal(options.stdio, "pipe");
      assert.deepEqual(args, ["network", "inspect", "--format", "{{json .IPAM.Config}}", ...ids]);
      return success(inventory ?? 'null\r\n[]\r\n[{"Subnet":"172.16.0.0/12"},{"Subnet":"192.168.0.0/16"},{"Subnet":"fd00::/64"}]');
    }
    if (args[0] === "compose" && args[1] === "-f") {
      assert.deepEqual(args, ["compose", "-f", "docker-compose.integration.yml", "--env-file", ".env.integration.local", "ps", "-q", "postgres"]);
      return success("1".repeat(64) + "\r\n");
    }
    if (args[0] === "inspect") {
      assert.equal(options.stdio, "pipe");
      const id = args.at(-1);
      if (args.at(-2).includes("OOMKilled")) return success("true|sensitive-example");
      if (id === "1".repeat(64)) return success(`${localTag}|${localDigest}|running|healthy\r\n`);
      assert.equal(id, "2".repeat(64));
      return success(fresh);
    }
    if (args[0] === "image") {
      assert.deepEqual(args, ["image", "inspect", "--format", "{{.Id}}", localTag]);
      return success(image);
    }
    if (args[0] === "logs") return success("sensitive-example no space left on device");
    const project = args[args.indexOf("-p") + 1];
    assert.match(project, /^two-check-[a-f0-9]{24}$/);
    const overlay = readFileSync(args[6], "utf8");
    assert.deepEqual(args.slice(0, 9), ["compose", "-p", project, "-f", "docker-compose.integration.yml",
      "-f", args[6], "--env-file", ".env.integration.local"]);
    assert.equal((overlay.match(/ports: !reset \[\]/g) ?? []).length, 4);
    assert.ok(overlay.includes('image: "' + localTag + '"'));
    assert.ok(overlay.includes('build: !reset null'));
    const command = args.slice(9);
    calls.push({ project, command, subnet: overlay.match(/subnet: "([\d.]+\/28)"/)[1] });
    if (command.includes("config")) {
      assert.equal(options.stdio, "pipe");
      const resources = part => Object.fromEntries([...part.matchAll(/^  ([\w-]+): \{name: ([\w-]+)\}/gm)]
        .map(([, key, name]) => [key, { name }]));
      const [prefix, volumeSpec] = overlay.split("\nvolumes:\n");
      assert.match(prefix, /^networks: !override$/m);
      assert.equal((prefix.match(/networks: !override \{two-integration:/g) ?? []).length, 3);
      assert.ok(prefix.includes("aliases: [two.test]"));
      const name = prefix.match(/name: ([a-z0-9-]+-two-integration)\n/)[1];
      const subnet = prefix.match(/subnet: "([\d.]+\/28)"/)[1];
      const isolated = prefix.includes("com.docker.network.bridge.gateway_mode_ipv4: isolated");
      assert.equal(isolated, parseInt(engine, 10) >= 28);
      const networks = { "two-integration": { name, internal: true, driver: "bridge",
        driver_opts: isolated ? { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" } : {},
        ipam: { config: [{ subnet }] } } };
      const services = Object.fromEntries(["postgres", "rustfs", "rustfs-data-init", "mailpit",
        "caddy", "caddy-ca-export", "test-runner"].map(key => [key, {}]));
      for (const service of Object.values(services)) service.networks = { "two-integration": {} };
      services.caddy.networks["two-integration"].aliases = ["two.test"];
      services.postgres.image = localTag;
      services.postgres.pull_policy = "never";
      services.postgres.volumes = [{ type: "volume", source: "postgres-data" }];
      services["test-runner"].volumes = [{ type: "bind", read_only: true, source: "/fixture/tests" }];
      const model = { name: project, volumes: resources(volumeSpec), networks, services };
      mutate?.(model);
      return { status: 0, stdout: JSON.stringify(model) };
    }
    if (command[0] === "ps") return success(command.includes("-q") ? target : ps);
    if (command[0] === "up" && command.at(-1) === "postgres" && collisions > 0) {
      collisions--;
      return { status: 1, stderr: "sensitive-example Pool overlaps with other one on this address space" };
    }
    if (failCleanup && command[0] === "down") return { status: 1, stderr: "sensitive-example" };
    if (failService && command.at(-1) === failService) {
      assert.equal(options.stdio, "pipe");
      return { status: 1, stderr: "Container sensitive-example is unhealthy" };
    }
    return { status: failTests && command.includes("--test") ? 1 : 0 };
  };
  return { calls, run };
}

test("integration uses fresh storage and preserves the exact test list on every run", t => {
  t.mock.method(console, "info", () => {});
  const { calls, run } = fixtureCompose();
  const suites = ["tests/*.test.mjs", "tests/integration/postgres.test.mjs", "tests/integration/local-s3.test.mjs"];
  runIsolatedIntegration(suites, run);
  runIsolatedIntegration(suites, run);
  const projects = new Set(calls.map(c => c.project));
  assert.equal(projects.size, 2);
  for (const project of projects) {
    const commands = calls.filter(c => c.project === project).map(c => c.command);
    const up = ["up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "180"];
    const once = ["run", "--rm", "-T", "--interactive=false", "--pull", "never", "--no-deps"];
    const runner = [...once, "test-runner", "node"];
    assert.equal(commands[0][0], "--profile");
    assert.deepEqual(commands.slice(1, -2), [
      [...up, "postgres"], ["ps", "-q", "postgres"], [...once, "rustfs-data-init"],
      [...up, "rustfs"], [...up, "mailpit"], [...up, "caddy"], [...once, "caddy-ca-export"],
      [...runner, "scripts/local-s3-init.mjs"], [...runner, "--test", ...suites], [...runner, "scripts/local-db-state.mjs"],
    ]);
    assert.deepEqual(commands.at(-2), commands[0]);
    assert.deepEqual(commands.at(-1), ["down", "--volumes"]);
  }
});

test("integration refuses shared volumes, published ports and writable binds before starting Docker services", t => {
  t.mock.method(console, "info", () => {});
  for (const mutate of [
    m => { m.name = "two332-integration"; },
    m => { m.services.postgres.image = "different"; },
    m => { m.services.postgres.build = { context: "." }; },
    m => { m.services.postgres.pull_policy = "always"; },
    m => { m.volumes["postgres-data"].name = "two332-integration-postgres-data"; },
    m => { m.volumes["caddy-data"].external = true; },
    m => { m.networks["two-integration"].name = "two332-integration-network"; },
    m => { m.networks["two-integration"].ipam.config[0].subnet = "192.0.2.0/24"; },
    m => { m.networks["two-integration"].ipam.config[0].gateway = "192.0.2.1"; },
    m => { m.networks["two-integration"].driver_opts.other = "unsafe"; },
    m => { m.networks["two-integration"].external = true; },
    m => { m.networks["two-integration"].internal = false; },
    m => { m.networks["two-host-access"] = {}; },
    m => { m.services.caddy.networks["two-integration"].aliases = []; },
    m => { m.services.mailpit.networks.extra = {}; },
    m => { m.services.postgres.ports = [{ published: "55432" }]; },
    m => { m.services["test-runner"].volumes[0].read_only = false; },
  ]) {
    const { run, calls } = fixtureCompose({ mutate });
    assert.throws(() => runIsolatedIntegration(["tests/*.test.mjs"], run), /Isolation check failed/);
    assert.equal(calls.length, 1);
  }
});

test("failed isolated tests remain failed and cleanup targets only their own project", t => {
  t.mock.method(console, "info", () => {});
  const { calls, run } = fixtureCompose({ failTests: true });
  assert.throws(() => runIsolatedIntegration(["tests/*.test.mjs"], run), /step failed \(tests\)/);
  assert.equal(new Set(calls.map(c => c.project)).size, 1);
  assert.deepEqual(calls.at(-1).command, ["down", "--volumes"]);
  let checks = 0;
  const changed = fixtureCompose({ mutate: m => { if (++checks === 2) m.volumes["rustfs-data"].external = true; } });
  assert.throws(() => runIsolatedIntegration(["tests/*.test.mjs"], changed.run), /Isolation check failed/);
  assert.ok(changed.calls.every(c => !c.command.includes("down")));
});

test("integration refuses a replaced local PostgreSQL image before creating or using a database", t => {
  t.mock.method(console, "info", () => {});
  const other = "sha256:" + "b".repeat(64);
  const stale = fixtureCompose({ image: other });
  assert.throws(() => runIsolatedIntegration([], stale.run), /image verification failed/);
  assert.equal(stale.calls.length, 0);
  const same = fixtureCompose({ target: "1".repeat(12) });
  assert.throws(() => runIsolatedIntegration([], same.run), /image mismatch/);
  assert.ok(!same.calls.some(c => c.command.includes("test-runner")));
  const changed = fixtureCompose({ fresh: other });
  assert.throws(() => runIsolatedIntegration([], changed.run), /image mismatch/);
  assert.ok(!changed.calls.some(c => c.command.includes("test-runner")));
  assert.deepEqual(changed.calls.at(-1).command, ["down", "--volumes"]);
});

test("collects safe diagnostics before teardown for both Docker Compose ps formats", t => {
  const output = [];
  t.mock.method(console, "info", text => output.push(text));
  const rows = [
    { ID: "b".repeat(64), Service: "rustfs", State: "exited", ExitCode: 137, Command: "sensitive-example" },
    { Service: "sensitive-example", State: "running" },
  ];
  for (const ps of [JSON.stringify(rows), rows.map(row => JSON.stringify(row)).join("\r\n"), "sensitive-example"]) {
    output.length = 0;
    const { run, calls } = fixtureCompose({ failService: "rustfs", ps });
    assert.throws(() => runIsolatedIntegration([], run), /step failed \(rustfs\)/);
    assert.deepEqual(calls.slice(-3).map(c => c.command[0]), ["ps", "--profile", "down"]);
    assert.ok(!calls.some(c => c.command.includes("test-runner")));
    const text = output.join("\n");
    assert.doesNotMatch(text, /sensitive-example/);
    assert.match(text, /action=rustfs exit=1 reason=unhealthy/);
    if (ps.startsWith("sensitive")) assert.match(text, /containers=unavailable/);
    else assert.match(text, /service=rustfs state=exited health=none exit=137 oom=true reason=disk-full/);
    assert.ok(text.indexOf("action=rustfs") < text.indexOf("START cleanup"));
  }
});

test("a failing fixture initializer blocks consumers and never retries a test", t => {
  t.mock.method(console, "info", () => {});
  for (const service of ["postgres", "rustfs-data-init", "mailpit", "caddy", "caddy-ca-export"]) {
    const { run, calls } = fixtureCompose({ failService: service });
    assert.throws(() => runIsolatedIntegration([], run), new RegExp("step failed \\(" + service + "\\)"));
    assert.equal(calls.filter(c => ["run", "up"].includes(c.command[0]) && c.command.at(-1) === service).length, 1);
    assert.ok(!calls.some(c => c.command.includes("test-runner")));
    assert.deepEqual(calls.at(-1).command, ["down", "--volumes"]);
  }
});

test("fixture subnet skips occupied CIDRs, partial ranges and all default Docker address pools", () => {
  const full = ["172.16.0.0/12", "192.168.0.0/16"];
  assert.match(chooseFixtureSubnet(full), /^10\.\d+\.\d+\.\d+\/28$/);
  // Fill the whole 10/8 except its very last /28, using progressively smaller blocks.
  const ranges = Array.from({ length: 20 }, (_, i) => {
    const n = 11 * 2 ** 24 - 2 ** (24 - i);
    return [24, 16, 8, 0].map(k => (n >>> k) & 255).join(".") + "/" + (9 + i);
  });
  assert.equal(chooseFixtureSubnet([...full, ...ranges]), "10.255.255.240/28");
  assert.throws(() => chooseFixtureSubnet([...full, ...ranges, "10.255.255.251/32"]), /No free private/);
  assert.throws(() => chooseFixtureSubnet(["10.2.3.4/8", ...full]), /No free private/);
  assert.throws(() => chooseFixtureSubnet(["255.0.0.1/33"]), /inventory/);
  assert.throws(() => chooseFixtureSubnet(["0.0.0.0/0"]), /No free private/);
});

test("fixture refuses malformed inventory and checks internal networking on older Docker engines", t => {
  const output = [];
  t.mock.method(console, "info", text => output.push(text));
  for (const inventory of ["broken", '[]\nnull\n[{"Subnet":"sensitive-example"}]', "[]\n[]"]) {
    const bad = fixtureCompose({ inventory });
    assert.throws(() => runIsolatedIntegration([], bad.run), /network inventory/);
    assert.equal(bad.calls.length, 0);
  }
  const offline = fixtureCompose();
  assert.throws(() => launchFixture([], offline.run, () => { throw Error("sensitive-example"); }), /host network interfaces/);
  assert.equal(offline.calls.length, 0);
  const old = fixtureCompose({ engine: "27.5.1" });
  runIsolatedIntegration([], old.run);
  assert.match(output.join("\n"), /NETWORK private-28 mode=internal attempt=1/);
  assert.doesNotMatch(output.join("\n"), /sensitive-example/);
});

test("fixture handles an IPAM race after cleanup without running any suite twice", t => {
  const output = [];
  t.mock.method(console, "info", message => output.push(message));
  for (const count of [1, 2, 3]) {
    const { run, calls } = fixtureCompose({ collisions: count });
    const check = () => runIsolatedIntegration(["tests/*.test.mjs"], run);
    if (count === 3) assert.throws(check, /step failed \(postgres\)/);
    else check();
    const starts = calls.filter(c => c.command[0] === "up" && c.command.at(-1) === "postgres");
    const attempts = Math.min(count + 1, 3);
    assert.equal(starts.length, attempts);
    assert.equal(new Set(starts.map(c => c.subnet)).size, attempts);
    assert.equal(new Set(starts.map(c => c.project)).size, attempts);
    assert.equal(calls.filter(c => c.command[0] === "down").length, attempts);
    assert.equal(calls.filter(c => c.command.includes("--test")).length, count === 3 ? 0 : 1);
    for (let i = 1; i < starts.length; ++i) {
      const last = calls.findIndex(c => c.project === starts[i - 1].project && c.command[0] === "down");
      assert.ok(last >= 0 && last < calls.indexOf(starts[i]));
    }
  }
  assert.match(output.join("\n"), /action=postgres exit=1 reason=network-pool/);
  assert.doesNotMatch(output.join("\n"), /sensitive-example/);
  const broken = fixtureCompose({ collisions: 1, failCleanup: true });
  assert.throws(() => runIsolatedIntegration([], broken.run), /step failed \(cleanup\)/);
  assert.equal(new Set(broken.calls.map(c => c.project)).size, 1);
});
