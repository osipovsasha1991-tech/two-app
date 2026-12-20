const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function reportInput(body) {
  if (!body || !["message","photo"].includes(body.kind) ||
      !["abuse","explicit","spam","privacy","other"].includes(body.reason) ||
      typeof body.id !== "string" || !idPattern.test(body.id)) return null;
  return { kind: body.kind, id: body.id, reason: body.reason };
}

// Keep the filter local. Never send private conversations to an external classifier.
export function unsafeText(value) {
  if (typeof value !== "string") return false;
  const normalized = value.normalize("NFKC").toLowerCase().replace(/[\p{Cf}\p{M}]/gu,"")
    .replace(/ё/g,"е").replace(/[^\p{L}\p{N}]+/gu," ").trim();
  return /(?:^| )(?:я тебя (?:убью|зарежу|изнасилую)|убью тебя|сдохни|убей себя|иди на хуй|иди нахуй|i (?:will|ll) kill you|kill yourself|go die|send nudes or else)(?: |$)/u.test(normalized)
    || /(?:^| )(?:д[еe]тск\p{L}* порн\p{L}*|child porn(?:ography)?)(?: |$)/u.test(normalized);
}

export async function registerReport(client, user, input) {
  const source = input.kind === "message"
    ? "SELECT sender_id AS author FROM messaging.messages WHERE id=$1 AND NOT deleted"
    : "SELECT created_by AS author FROM public.couple_photos WHERE id=$1 AND visibility='shared' AND couple_id::text=current_setting('app.couple_id',true)";
  const result = await client.query(`
    INSERT INTO public.safety_reports(reporter,subject_id,kind,item_id,reason)
    SELECT $2::uuid,author,$3,$1,$4 FROM (${source}) item
    WHERE author<>$2::uuid AND $2::text=current_setting('app.user_id',true)
    ON CONFLICT (reporter,kind,item_id) DO NOTHING RETURNING id`,
    [input.id,user,input.kind,input.reason]);
  if (result.rows[0]) return { id:result.rows[0].id, notify:true };
  const existing = await client.query(
    "SELECT id,notified_at FROM public.safety_reports WHERE reporter=$1 AND kind=$2 AND item_id=$3",
    [user,input.kind,input.id]);
  return existing.rows[0] ? { id:existing.rows[0].id, notify:!existing.rows[0].notified_at } : null;
}
