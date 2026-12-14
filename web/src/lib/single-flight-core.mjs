/** Starts one in-process job at a time; the database queue still coordinates replicas. */
export function createSingleFlight(task) {
  if (typeof task !== "function") throw new Error("Single-flight task must be a function.");
  let active = false;
  return function start(...args) {
    if (active) return { started: false };
    active = true;
    const promise = Promise.resolve().then(()=>task(...args)).finally(() => { active = false; });
    return { started: true, promise };
  };
}
