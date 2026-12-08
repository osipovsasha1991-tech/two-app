import { runStagingS3Preflight } from "./staging-s3-preflight-core.mjs";

const [mode = "roundtrip", ...extra] = process.argv.slice(2);
if (extra.length) {
  console.error("FAIL    Staging S3 preflight: unsupported arguments; target names and object keys are fixed internally.");
  process.exitCode = 1;
} else {
  try {
    const result = await runStagingS3Preflight({ mode });
    if (!result.ok) process.exitCode = 1;
  } catch {
    console.error("FAIL    Staging S3 preflight: an internal operation failed; provider details and credentials were suppressed.");
    process.exitCode = 1;
  }
}
