import { queuePartnerReminder } from "./partner-event-reminder.mjs";

function reply(status, body, extra) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store", ...extra } });
}

// Mount as a POST handler at a fixed application URL. The caller implements
// authorization, origin/CSRF checks, bounded parsing and the transaction on
// the project's existing infrastructure. Neither URL nor identity comes from JSON.
export function makeReminderRoute({ authorizeMutation, readJson, transact, cooldownMs }) {
  for (const fn of [authorizeMutation, readJson, transact]) {
    if (typeof fn !== "function") throw new TypeError("Missing reminder dependency");
  }
  return async function POST(request) {
    if (request.method !== "POST") return reply(405, { status: "invalid" }, { Allow: "POST" });
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return reply(415, { status: "invalid" });
    }
    try {
      const session = await authorizeMutation(request);
      if (!session?.userId) return reply(403, { status: "unavailable" });
      let body;
      try {
        body = await readJson(request, 2048);
      } catch {
        return reply(400, { status: "invalid" });
      }
      const keys = ["eventId", "occurrenceId", "requestId"];
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).length !== keys.length || !keys.every(key => Object.hasOwn(body, key))) {
        return reply(400, { status: "invalid" });
      }
      const result = await queuePartnerReminder(
        { ...body, senderId: session.userId },
        (input, run) => transact(input, run, session), cooldownMs
      );
      switch (result.status) {
        case "queued": return reply(202, result);
        case "conflict": return reply(409, { status: "conflict" });
        case "duplicate": return reply(200, result);
        case "invalid": return reply(400, result);
        case "cooldown": return reply(429, result, { "Retry-After": String(Math.ceil(result.retryAfterMs / 1000)) });
        default: return reply(404, { status: "unavailable" });
      }
    } catch {
      return reply(503, { status: "error" });
    }
  };
}
