import { lockedMemberIds } from "@/lib/couple-membership";
import { NextResponse } from "next/server";
import { db, inOfflineTransaction } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { isValidDateOnly } from "@/lib/calendar-core.mjs";
import { buildExpenseSplits, budgetUsage, calculateBalances, normalizeCurrency, parseMoneyUnits } from "@/lib/finance-core.mjs";
import { isUuid } from "@/lib/image-upload";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };
const amountPattern = /^\d{1,14}(?:[.,]\d{1,4})?$/u;

async function requestContext() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore }) };
  const member = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
  if (!member.rows[0]) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore }) };
  if (!(await consumeRateLimit(`couple-finance:${user.id}`, 240, 3600))) return { response: jsonTooManyRequests() };
  return { user, coupleId: String(member.rows[0].couple_id) };
}

function safeAmount(value: unknown): string | null {
  if (typeof value !== "string" || !amountPattern.test(value)) return null;
  const units = parseMoneyUnits(value);
  return units !== null && units > BigInt(0) ? value.replace(",", ".") : null;
}

function periodBounds(period: string) {
  const now = new Date();
  if (period === "month") return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) };
  if (period === "year") return { start: `${now.getUTCFullYear()}-01-01`, end: `${now.getUTCFullYear()}-12-31` };
  return { start: null, end: null };
}

export async function GET(request: Request) {
  try {
    const auth = await requestContext();
    if ("response" in auth) return auth.response;
    const url = new URL(request.url);
    const period = ["month", "year", "all"].includes(url.searchParams.get("period") ?? "") ? url.searchParams.get("period")! : "month";
    const bounds = periodBounds(period);
    const tripId = url.searchParams.get("tripId");
    if (tripId && !isUuid(tripId)) return NextResponse.json({ error: "Путешествие не найдено." }, { status: 400, headers: noStore });
    const [members, expenseRows, settlementRows, budgetRows, categoryRows] = await Promise.all([
      db.query(`SELECT cm.user_id AS "userId",p.display_name AS "displayName",cm.role FROM couple_members cm LEFT JOIN profiles p ON p.user_id=cm.user_id WHERE cm.couple_id=$1 ORDER BY cm.joined_at`, [auth.coupleId]),
      db.query(`SELECT e.id,e.title,e.amount::text,e.currency,e.category,e.paid_on::text AS "paidOn",e.paid_by AS "paidBy",e.split_method AS "splitMethod",e.trip_id AS "tripId",e.comment,
          e.created_at AS "createdAt",COALESCE((SELECT json_agg(json_build_object('userId',s.user_id,'amount',s.amount::text,'shareBasisPoints',s.share_basis_points) ORDER BY s.user_id)
            FROM couple_finance_expense_splits s WHERE s.couple_id=e.couple_id AND s.expense_id=e.id),'[]'::json) AS splits
        FROM couple_finance_expenses e WHERE e.couple_id=$1 AND ($2::date IS NULL OR e.paid_on BETWEEN $2::date AND $3::date)
          AND ($4::uuid IS NULL OR e.trip_id=$4::uuid) ORDER BY e.paid_on DESC,e.created_at DESC LIMIT 200`, [auth.coupleId,bounds.start,bounds.end,tripId]),
      db.query(`SELECT ${inOfflineTransaction()?"id,note,":""}from_user_id AS "fromUserId",to_user_id AS "toUserId",amount::text,currency,settled_on::text AS "settledOn"
        FROM couple_finance_settlements WHERE couple_id=$1 AND ($2::date IS NULL OR settled_on BETWEEN $2::date AND $3::date) ORDER BY settled_on DESC`, [auth.coupleId,bounds.start,bounds.end]),
      db.query(`SELECT b.id,b.trip_id AS "tripId",b.name,b.category,b.amount::text,b.currency,b.starts_on::text AS "startsOn",b.ends_on::text AS "endsOn",
          COALESCE((SELECT SUM(e.amount) FROM couple_finance_expenses e WHERE e.couple_id=b.couple_id AND e.currency=b.currency AND e.paid_on BETWEEN b.starts_on AND b.ends_on
            AND (b.trip_id IS NULL OR e.trip_id=b.trip_id) AND (b.category IS NULL OR lower(e.category)=lower(b.category))),0)::text AS spent
        FROM couple_finance_budgets b WHERE b.couple_id=$1 AND ($2::uuid IS NULL OR b.trip_id=$2::uuid) ORDER BY b.starts_on DESC LIMIT 100`, [auth.coupleId,tripId]),
      db.query(`SELECT name FROM couple_finance_categories WHERE couple_id=$1 UNION SELECT DISTINCT category AS name FROM couple_finance_expenses WHERE couple_id=$1 ORDER BY name`, [auth.coupleId]),
    ]);
    const expenses = expenseRows.rows;
    const settlements = settlementRows.rows;
    const balances = calculateBalances(expenses.map((row) => ({ amount: row.amount, currency: row.currency, paidBy: row.paidBy, splits: row.splits })), settlements);
    const totals = new Map<string, bigint>();
    for (const row of expenses) { const key = row.currency; totals.set(key, (totals.get(key) ?? BigInt(0)) + (parseMoneyUnits(row.amount) ?? BigInt(0))); }
    const scale = BigInt(10000);
    const spending = [...totals].map(([currency, units]) => ({ currency, amount: (units / scale).toString() + (units % scale ? "." + ("0000" + String(units % scale)).slice(-4).replace(/0+$/u, "") : "") }));
    return NextResponse.json({ period, bounds, members: members.rows, expenses, settlements, balances: balances.map((balance) => { const { units, ...publicBalance } = balance; void units; return publicBalance; }), spending,
      budgets: budgetRows.rows.map((row) => ({ ...row, usage: budgetUsage(row.amount, row.spent) })), categories: categoryRows.rows.map((row) => row.name) }, { headers: noStore });
  } catch {
    console.error("Shared finance data could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить совместные финансы." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await requestContext();
    if ("response" in auth) return auth.response;
    const body = await readBoundedJson(request, 24 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    const kind = input.kind;
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [auth.coupleId]);
      const ids = await lockedMemberIds(client, auth.coupleId);
      if (!ids.includes(auth.user.id)) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Участник пары не найден." }, { status: 403, headers: noStore }); }

      if (kind === "expense") {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const amount = safeAmount(input.amount);
        const currency = normalizeCurrency(input.currency);
        const category = typeof input.category === "string" ? input.category.trim() : "";
        const paidBy = typeof input.paidBy === "string" ? input.paidBy : auth.user.id;
        const paidOn = typeof input.paidOn === "string" ? input.paidOn : new Date().toISOString().slice(0, 10);
        const method = input.splitMethod;
        const tripId = input.tripId == null || input.tripId === "" ? null : input.tripId;
        if (!title || title.length > 180 || !amount || !currency || !category || category.length > 80 || !ids.includes(paidBy)
          || !isValidDateOnly(paidOn) || !["equal","percent","amount","payer"].includes(String(method))
          || typeof input.comment === "string" && input.comment.length > 3000 || tripId !== null && !isUuid(tripId)) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте описание, сумму, категорию и участников." }, { status: 400, headers: noStore });
        }
        if (tripId) {
          const trip = await client.query("SELECT 1 FROM couple_trips WHERE id=$1 AND couple_id=$2 AND status<>'archived'", [tripId,auth.coupleId]);
          if (!trip.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore }); }
        }
        const split = buildExpenseSplits({ amount, method: method as "equal" | "percent" | "amount" | "payer", paidBy, members: ids.map((id) => ({ id })), distribution: input.distribution && typeof input.distribution === "object" ? input.distribution as Record<string,string|number> : {} });
        if ("error" in split) { await client.query("ROLLBACK"); return NextResponse.json({ error: split.error }, { status: 400, headers: noStore }); }
        const saved = await client.query(`INSERT INTO couple_finance_expenses (couple_id,trip_id,title,amount,currency,category,paid_on,paid_by,split_method,comment,created_by)
          VALUES ($1,$2,$3,$4::numeric,$5,$6,$7::date,$8,$9,$10,$11) RETURNING id`, [auth.coupleId,tripId,title,amount,currency,category,paidOn,paidBy,method,typeof input.comment === "string" ? input.comment.trim() : "",auth.user.id]);
        for (const row of split.splits) await client.query(`INSERT INTO couple_finance_expense_splits (couple_id,expense_id,user_id,amount,share_basis_points)
          VALUES ($1,$2,$3,$4::numeric,$5)`, [auth.coupleId,saved.rows[0].id,row.userId,row.amount,row.shareBasisPoints]);
        await client.query("INSERT INTO couple_finance_categories (couple_id,name,created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [auth.coupleId,category,auth.user.id]);
        await client.query("COMMIT");
        return NextResponse.json({ id: saved.rows[0].id }, { status: 201, headers: noStore });
      }

      if (kind === "settlement") {
        const amount = safeAmount(input.amount); const currency = normalizeCurrency(input.currency);
        const fromUserId = typeof input.fromUserId === "string" ? input.fromUserId : "";
        const toUserId = typeof input.toUserId === "string" ? input.toUserId : "";
        const settledOn = typeof input.settledOn === "string" ? input.settledOn : new Date().toISOString().slice(0,10);
        const note = typeof input.note === "string" ? input.note.trim() : "";
        if (!amount || !currency || !ids.includes(fromUserId) || !ids.includes(toUserId) || fromUserId===toUserId || !isValidDateOnly(settledOn) || note.length>1000) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте участников и сумму расчёта." }, { status: 400, headers: noStore });
        }
        const saved = await client.query(`INSERT INTO couple_finance_settlements (couple_id,from_user_id,to_user_id,amount,currency,settled_on,note,created_by)
          VALUES ($1,$2,$3,$4::numeric,$5,$6::date,$7,$8) RETURNING id`, [auth.coupleId,fromUserId,toUserId,amount,currency,settledOn,note,auth.user.id]);
        await client.query("COMMIT"); return NextResponse.json({ id: saved.rows[0].id }, { status: 201, headers: noStore });
      }

      if (kind === "budget") {
        const name = typeof input.name === "string" ? input.name.trim() : "";
        const amount = safeAmount(input.amount); const currency = normalizeCurrency(input.currency);
        const category = input.category == null || input.category === "" ? null : typeof input.category === "string" ? input.category.trim() : undefined;
        const startsOn = input.startsOn; const endsOn = input.endsOn;
        const tripId = input.tripId == null || input.tripId === "" ? null : input.tripId;
        if (!name || name.length>120 || !amount || !currency || category===undefined || category!==null && (!category || category.length>80)
          || typeof startsOn!=="string" || !isValidDateOnly(startsOn) || typeof endsOn!=="string" || !isValidDateOnly(endsOn) || endsOn<startsOn || tripId!==null && !isUuid(tripId)) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте параметры бюджета." }, { status: 400, headers: noStore });
        }
        if (tripId) { const trip=await client.query("SELECT 1 FROM couple_trips WHERE id=$1 AND couple_id=$2",[tripId,auth.coupleId]); if(!trip.rowCount){await client.query("ROLLBACK");return NextResponse.json({error:"Путешествие не найдено."},{status:404,headers:noStore});} }
        const saved=await client.query(`INSERT INTO couple_finance_budgets (couple_id,trip_id,name,category,amount,currency,starts_on,ends_on,created_by)
          VALUES ($1,$2,$3,$4,$5::numeric,$6,$7::date,$8::date,$9) RETURNING id`,[auth.coupleId,tripId,name,category,amount,currency,startsOn,endsOn,auth.user.id]);
        await client.query("COMMIT"); return NextResponse.json({id:saved.rows[0].id},{status:201,headers:noStore});
      }

      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Неизвестный тип записи." }, { status: 400, headers: noStore });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  } catch {
    console.error("Shared finance record could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить финансовую запись." }, { status: 500, headers: noStore });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await requestContext(); if ("response" in auth) return auth.response;
    const body = await readBoundedJson(request, 20 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте запись." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>; const id = typeof input.id === "string" ? input.id : "";
    const kind = typeof input.kind === "string" ? input.kind : "";
    if (!isUuid(id)) return NextResponse.json({ error: "Запись не найдена." }, { status: 404, headers: noStore });
    if (kind === "expense") {
      const amount=safeAmount(input.amount); const currency=normalizeCurrency(input.currency); const title=typeof input.title==="string"?input.title.trim():"";
      const category=typeof input.category==="string"?input.category.trim():""; const paidBy=typeof input.paidBy==="string"?input.paidBy:"";
      const paidOn=typeof input.paidOn==="string"?input.paidOn:""; const method=input.splitMethod;
      const tripId=input.tripId==null||input.tripId===""?null:input.tripId;
      if(!amount||!currency||!title||title.length>180||!category||category.length>80||!isValidDateOnly(paidOn)||!["equal","percent","amount","payer"].includes(String(method))||tripId!==null&&!isUuid(tripId)) return NextResponse.json({error:"Проверьте данные расхода."},{status:400,headers:noStore});
      const client=await db.connect(); let destroy=false;
      try {
        await client.query("BEGIN"); await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE",[auth.coupleId]);
        const ids = await lockedMemberIds(client, auth.coupleId);
        if (!ids.includes(auth.user.id)) { await client.query("ROLLBACK"); return NextResponse.json({error:"Участник пары не найден."},{status:403,headers:noStore}); }
        if(!ids.includes(paidBy)){await client.query("ROLLBACK");return NextResponse.json({error:"Плательщик не является участником пары."},{status:400,headers:noStore});}
        if(tripId){const trip=await client.query("SELECT 1 FROM couple_trips WHERE id=$1 AND couple_id=$2 AND status<>'archived'",[tripId,auth.coupleId]);if(!trip.rowCount){await client.query("ROLLBACK");return NextResponse.json({error:"Путешествие не найдено."},{status:404,headers:noStore});}}
        const split=buildExpenseSplits({amount,method:method as "equal"|"percent"|"amount"|"payer",paidBy,members:ids.map((memberId)=>({id:memberId})),distribution:input.distribution&&typeof input.distribution==="object"?input.distribution as Record<string,string|number>: {}});
        if("error" in split){await client.query("ROLLBACK");return NextResponse.json({error:split.error},{status:400,headers:noStore});}
        const existing=await client.query("SELECT id FROM couple_finance_expenses WHERE id=$1 AND couple_id=$2 FOR UPDATE",[id,auth.coupleId]);
        if(!existing.rowCount){await client.query("ROLLBACK");return NextResponse.json({error:"Расход не найден."},{status:404,headers:noStore});}
        await client.query(`UPDATE couple_finance_expenses SET trip_id=$3,title=$4,amount=$5::numeric,currency=$6,category=$7,paid_on=$8::date,paid_by=$9,split_method=$10,comment=$11,updated_at=NOW() WHERE id=$1 AND couple_id=$2`,[id,auth.coupleId,tripId,title,amount,currency,category,paidOn,paidBy,method,typeof input.comment==="string"?input.comment.trim().slice(0,3000):""]);
        await client.query("DELETE FROM couple_finance_expense_splits WHERE couple_id=$1 AND expense_id=$2",[auth.coupleId,id]);
        for(const row of split.splits) await client.query("INSERT INTO couple_finance_expense_splits (couple_id,expense_id,user_id,amount,share_basis_points) VALUES ($1,$2,$3,$4::numeric,$5)",[auth.coupleId,id,row.userId,row.amount,row.shareBasisPoints]);
        await client.query("COMMIT");return NextResponse.json({success:true},{headers:noStore});
      }catch(error){try{await client.query("ROLLBACK");}catch{destroy=true;}throw error;}finally{client.release(destroy);}
    }
    if (kind === "budget") {
      const name=typeof input.name==="string"?input.name.trim():"";const amount=safeAmount(input.amount);const currency=normalizeCurrency(input.currency);
      const category=input.category==null||input.category===""?null:typeof input.category==="string"?input.category.trim():undefined;
      if(!name||name.length>120||!amount||!currency||category===undefined||category!==null&&(!category||category.length>80)||typeof input.startsOn!=="string"||!isValidDateOnly(input.startsOn)||typeof input.endsOn!=="string"||!isValidDateOnly(input.endsOn)||input.endsOn<input.startsOn) return NextResponse.json({error:"Проверьте параметры бюджета."},{status:400,headers:noStore});
      const saved=await db.query(`UPDATE couple_finance_budgets SET name=$3,category=$4,amount=$5::numeric,currency=$6,starts_on=$7::date,ends_on=$8::date,updated_at=NOW() WHERE id=$1 AND couple_id=$2 RETURNING id`,[id,auth.coupleId,name,category,amount,currency,input.startsOn,input.endsOn]);
      if(!saved.rowCount)return NextResponse.json({error:"Бюджет не найден."},{status:404,headers:noStore});return NextResponse.json({success:true},{headers:noStore});
    }
    return NextResponse.json({error:"Неизвестный тип записи."},{status:400,headers:noStore});
  } catch {
    console.error("Shared finance record could not be updated.");
    return NextResponse.json({error:"Не удалось обновить финансовую запись."},{status:500,headers:noStore});
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth=await requestContext();if("response" in auth)return auth.response;
    const url=new URL(request.url);const id=url.searchParams.get("id")??"";const kind=url.searchParams.get("kind")??"";
    if(!isUuid(id)||!["expense","settlement","budget"].includes(kind))return NextResponse.json({error:"Запись не найдена."},{status:404,headers:noStore});
    const table=kind==="expense"?"couple_finance_expenses":kind==="settlement"?"couple_finance_settlements":"couple_finance_budgets";
    const result=await db.query(`DELETE FROM ${table} WHERE id=$1 AND couple_id=$2 RETURNING id`,[id,auth.coupleId]);
    if(!result.rowCount)return NextResponse.json({error:"Запись не найдена."},{status:404,headers:noStore});
    return NextResponse.json({success:true},{headers:noStore});
  } catch {
    console.error("Shared finance record could not be deleted.");
    return NextResponse.json({error:"Не удалось удалить финансовую запись."},{status:500,headers:noStore});
  }
}
