import type { PoolClient } from "pg";
import { persistNotificationCandidates } from "./notification-data";
import { recordPrice, type PriceDetails } from "./ozon-price.mjs";

type Purchase = { id: string; title: string; details: PriceDetails; completedAt?: string | null };
const amount = (cents: number) => (cents / 100).toLocaleString("ru-RU") + " ₽";

export async function savePrice(client: PoolClient, item: Purchase, cents: number | null, source: "manual" | "ozon") {
  if (!item.details.ozonUrl || item.completedAt || item.details.purchased) return;
  const now = Date.now();
  const result = cents ? recordPrice(item.details, cents, source, now) : { details: item.details, alert: null };
  if (source === "ozon") {
    result.details.checkedAt = now;
    result.details.priceStatus = cents ? "ok" : "unavailable";
  }
  item.details = result.details;
  await client.query("UPDATE couple_entries SET details=$2::jsonb WHERE id=$1", [item.id, JSON.stringify(item.details)]);
  if (!result.alert || !cents) return;
  const previous = item.details.priceHistory!.at(-2)!.cents;
  const label = result.alert === "target" ? "Цена достигла цели" : result.alert === "down" ? "Подешевело" : "Подорожало";
  const members = await client.query("SELECT user_id FROM couple_members WHERE couple_id=current_setting('app.couple_id')::uuid");
  const actor = (await client.query("SELECT current_setting('app.user_id') AS id")).rows[0].id;
  for (const member of members.rows) {
    await client.query("SELECT set_config('app.user_id',$1,true)", [member.user_id]);
    await persistNotificationCandidates(client, member.user_id, [{
      dedupeKey: "ozon:" + item.id + ":" + now, kind: "task", title: label + " · " + item.title.slice(0, 145),
      body: amount(previous) + " → " + amount(cents) + (source === "manual" ? " · Введено вручную" : " · Ozon"),
      calendarEventId: null, targetDate: null, entryId: item.id,
    }]);
  }
  await client.query("SELECT set_config('app.user_id',$1,true)", [actor]);
}
