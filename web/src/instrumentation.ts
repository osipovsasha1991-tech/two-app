export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Next.js documents runtime-specific require() here so the Edge instrumentation graph never resolves Node-only modules.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("./instrumentation-node").registerNodeInstrumentation();
  }
}
