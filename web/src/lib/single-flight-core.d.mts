export function createSingleFlight<T, A extends unknown[]>(task: (...args:A) => Promise<T>): (...args:A) => { started: true; promise: Promise<T> } | { started: false };
