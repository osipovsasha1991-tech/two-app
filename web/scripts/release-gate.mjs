import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { validateFullReleaseGate } from "./release-gate-core.mjs";
import { createIsolatedE2eEnvironment } from "./e2e-server.mjs";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";

export function runReleaseGate({ env = process.env, run = spawnSync, log = console } = {}) {
  const validation = validateFullReleaseGate(env);
  if (!validation.ok) {
    log.error("Release gate BLOCKED. Configure the isolated local integration targets; no tests or service connections were started.");
    for (const problem of validation.problems) log.error(`- ${problem}`);
    return 2;
  }

  const steps = [
    ["npm", ["test"], env],
    ["npm", ["run", "test:e2e"], env],
    ["npm", ["exec", "--", "tsc", "--noEmit"], env],
    ["npm", ["run", "lint"], env],
    ["npm", ["run", "build"], createIsolatedE2eEnvironment("http://127.0.0.1:3000", env)],
    ["git", ["diff", "--check"], env],
  ];
  for (const [command, args, commandEnv] of steps) {
    const executable = command === "npm" ? npm : command;
    log.info(`Release gate: ${command} ${args.join(" ")}`);
    const result = run(executable, args, { stdio: "inherit", env: commandEnv, shell: process.platform === "win32" });
    if (result.error || result.status !== 0) {
      log.error(`Release gate FAILED at: ${command} ${args.join(" ")}`);
      return result.status || 1;
    }
  }
  log.info("Release gate PASS. PostgreSQL, S3, API smoke, local SMTP sink, and localhost E2E ran with explicit isolated targets.");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = runReleaseGate();
}
