export function createSingleFlight<T>(task: () => Promise<T>): () => { started: true; promise: Promise<T> } | { started: false };
