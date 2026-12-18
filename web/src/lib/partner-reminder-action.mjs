// One instance per authenticated viewer and event occurrence. Keep the instance
// while retrying. Dispose it on account, couple or occurrence changes.
export function makeReminderAction({eventId, occurrenceId}, send, newKey = () => crypto.randomUUID()) {
  let requestId, pending;
  return function remind() {
    if (pending) return pending;
    requestId ??= newKey();
    const body = Object.freeze({ eventId, occurrenceId, requestId });
    pending = Promise.resolve().then(() => send(body)).then(result => {
      if (!["queued", "duplicate", "conflict", "cooldown", "unavailable", "invalid"].includes(result?.status)) {
        throw new Error("No reliable acknowledgement");
      }
      requestId = undefined;
      return result;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
