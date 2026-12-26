import { createHash } from "node:crypto";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { calendarTransaction, currentPair, uuid } from "@/lib/calendar-transaction";
import { normalizeVehicle, vehicleFields, vehicleSelect, type Vehicle } from "@/lib/vehicle-core.mjs";

function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
}
const unauthenticated = () => reply({ error: "Сначала войдите в аккаунт." }, 401);
const conflict = () => reply({ error: "Данные уже изменились. Обновите список автомобилей." }, 409);
const missing = () => reply({ error: "Автомобиль недоступен." }, 404);
const invalid = () => reply({ error: "Проверьте данные автомобиля." }, 400);
const failed = () => reply({ error: "Не удалось выполнить запрос. Попробуйте ещё раз." }, 503);

// A repeated POST after losing the response should return the same car.
// Scope the operation ID to its creator, even for cars shared with a partner.
function creationId(userId: string, requestId: string) {
  const hash = createHash("sha256").update(`vehicle:${userId}:${requestId}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return unauthenticated();
    return await calendarTransaction(async client => {
      if (new URL(request.url).searchParams.get("count") === "1") {
        // Same user and couple policies as the list, without loading vehicle or file details.
        const result = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM vehicles");
        return reply({ count: result.rows[0].count });
      }
      const result = await client.query<Vehicle>(`SELECT ${vehicleFields}, coalesce((SELECT json_agg(json_build_object(
        'id',f.id,'name',f.file_name,'kind',f.kind) ORDER BY f.created_at)
        FROM vehicle_files f WHERE f.vehicle_id=vehicles.id),'[]') AS files
        FROM vehicles ORDER BY created_at, id`);
      return reply({ vehicles: result.rows });
    });
  } catch { return failed(); }
}

async function change(request: Request) {
  if (!isSameOriginRequest(request)) return reply({ error: "Запрос отклонён." }, 403);
  try {
    const user = await getCurrentUser();
    if (!user) return unauthenticated();
    if (!await consumeRateLimit("vehicles:" + user.id, 120, 3600)) return jsonTooManyRequests();
    const raw = await readBoundedJson(request, 4096);
    if (!raw) return invalid();
    const creating = request.method === "POST";
    const key = creating ? raw.requestId : raw.id;
    if (typeof key !== "string" || !uuid.test(key)) return invalid();
    if (!creating && (!Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1)) return invalid();
    const id = creating ? creationId(user.id, key) : key;
    const removed = request.method === "PATCH" ? raw.removeFiles ?? [] : [];
    if (!Array.isArray(removed) || removed.length > 31 ||
        removed.some(id => typeof id !== "string" || !uuid.test(id))) return invalid();
    const draft = request.method === "DELETE" ? null : normalizeVehicle(raw);
    return await calendarTransaction(async client => {
      const ctx = await currentPair(client, user.id, true);
      const shared = draft?.scope === "couple";
      if (shared && !ctx) return reply({ error: "Общее пространство недоступно." }, 409);
      if (creating) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 351))", [user.id]);
      }
      const prior = (await client.query<Vehicle>(`${vehicleSelect} WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!creating) {
        if (!prior) return missing();
        if (prior.revision !== raw.revision) return conflict();
        if (!draft) {
          const removed = await client.query("DELETE FROM vehicles WHERE id=$1 AND revision=$2", [id, prior.revision]);
          return removed.rowCount === 1 ? reply({ ok: true }) : conflict();
        }
        if (!prior.isOwner && prior.scope !== draft.scope) return missing();
      } else if (prior) {
        return prior.isOwner && JSON.stringify(normalizeVehicle(prior)) === JSON.stringify(draft)
          ? reply({ vehicle: prior }) : conflict();
      }
      if (!draft) return invalid();
      if (creating && (await client.query("SELECT 1 FROM vehicles WHERE owner_user_id=$1 OFFSET 29 LIMIT 1", [user.id])).rowCount)
        return reply({ error: "Можно добавить до 30 автомобилей." }, 409);
      const args = [id, shared ? ctx?.pair : null, draft.make, draft.model, draft.osago, draft.kasko, draft.service,
        "nickname" in raw ? draft.nickname ?? null : prior?.nickname ?? null,
        ...(["osago", "kasko", "service"] as const).map(kind => {
          const key = `${kind}Days` as const;
          return !draft[kind] ? null : key in raw ? draft[key] ?? null : prior?.[key] ?? null;
        })];
      const result = creating
        ? await client.query<Vehicle>(`INSERT INTO vehicles(id,couple_id,make,model,osago,kasko,service,nickname,osago_days,kasko_days,service_days,owner_user_id)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING RETURNING ${vehicleFields}`, [...args, user.id])
        : await client.query<Vehicle>(`UPDATE vehicles SET couple_id=$2, make=$3, model=$4, osago=$5, kasko=$6, service=$7,
            nickname=$8, osago_days=$9, kasko_days=$10, service_days=$11,
            revision=revision+1, updated_at=now() WHERE id=$1 AND revision=$12 RETURNING ${vehicleFields}`, [...args, raw.revision]);
      // Commit file removal and any change of visibility together.
      if (result.rowCount === 1 && removed.length) {
        await client.query("DELETE FROM vehicle_files WHERE vehicle_id=$1 AND id=ANY($2::uuid[])",[id,removed]);
      }
      return result.rowCount === 1 ? reply({ vehicle: result.rows[0] }, creating ? 201 : 200) : conflict();
    });
  } catch (error) {
    return error instanceof RangeError ? reply({ error: error.message }, 400) : failed();
  }
}

export { change as POST, change as PATCH, change as DELETE };
