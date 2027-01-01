import type { PoolClient } from "pg";
import { NextResponse } from "next/server";
import {selectOfflineSpace} from "./offline-selection";
import { db } from "./db";
import { isItem, parseRow, reconcile, target, type Change, type Row } from "./shopping-sync";

// One statement gives a consistent list + item snapshot, even during legacy
// writes. Never include unrelated entry fields, profiles or other collections.
export async function shoppingRows(client: Pick<PoolClient, "query">, coupleId: string): Promise<Row[]> {
  const {rows} = await client.query(`
    SELECT id, name, NULL::uuid AS "listId", NULL::jsonb AS details, 0 AS position, created_at
      FROM couple_shopping_lists WHERE couple_id=$1
    UNION ALL
    SELECT id, title, shopping_list_id, details || jsonb_build_object('purchased',
           completed_at IS NOT NULL OR COALESCE(details->>'purchased'='true', false)), sort_order, created_at
      FROM couple_entries WHERE couple_id=$1 AND kind='collection' AND collection_category='shopping'
        AND shopping_list_id IS NOT NULL
    ORDER BY "listId" NULLS FIRST, position, created_at DESC, id`, [coupleId]);
  return rows.map(({id,name,listId,details}) => parseRow(listId ? {id,name,listId,details} : {id,name}));
}

export async function shoppingSnapshot(request: Request, userId: string, coupleId: string) {
  const scope = userId + ":" + coupleId;
  if (request.headers.get("X-Two-Shopping") !== scope)
    return NextResponse.json({error:"Пространство изменилось."}, {status:403});
  const rows = await shoppingRows(db, coupleId);
  const response = NextResponse.json({scope, rows}, {headers:{"Cache-Control":"private, no-store"}});
  // A local storage selector only. Never accepted as authentication.
  await selectOfflineSpace(response,scope);
  return response;
}

// Both write paths hold the membership and pair locks for the whole transaction.
// The FK alone would leave unassigned products behind.
export async function deleteShoppingList(client: PoolClient, coupleId: string, id: string, deleteItems: boolean) {
  if (deleteItems) {
    await client.query(`DELETE FROM couple_entries WHERE couple_id=$1 AND shopping_list_id=$2
      AND kind='collection' AND collection_category='shopping'`, [coupleId,id]);
  }
  await client.query("DELETE FROM couple_shopping_lists WHERE couple_id=$1 AND id=$2", [coupleId,id]);
}

// The caller holds the same pair / membership locks as legacy list and entry
// writers. Entity UUIDs are stable across retries and across dependent creates.
export async function syncShopping(client: PoolClient, userId: string, coupleId: string, input: Change) {
  const rows = await shoppingRows(client, coupleId);
  const {change, error, resolution} = reconcile(rows, input);
  if (!change) return {rows, error, resolution};
  const {before, after} = change;
  const row = target(change);
  if (!isItem(row)) {
    if (!after) {
      await deleteShoppingList(client,coupleId,row.id,change.deleteItems === true);
    } else if (before) {
      await client.query("UPDATE couple_shopping_lists SET name=$3, updated_at=now() WHERE couple_id=$1 AND id=$2",
        [coupleId,row.id,row.name]);
    } else {
      await client.query("INSERT INTO couple_shopping_lists(couple_id,id,name,created_by) VALUES ($1,$2,$3,$4)",
        [coupleId,row.id,row.name,userId]);
    }
  } else if (!after) {
    await client.query(`DELETE FROM couple_entries WHERE couple_id=$1 AND id=$2
      AND kind='collection' AND collection_category='shopping' AND shopping_list_id=$3`, [coupleId,row.id,row.listId]);
  } else {
    const listName = rows.find(r => r.id === row.listId)!.name;
    const details = {...row.details, shoppingListId:row.listId, listName};
    const args = [coupleId,row.id,row.listId,row.name,JSON.stringify(details),!!row.details.purchased];
    if (before) {
      await client.query(`UPDATE couple_entries SET title=$4, details=$5::jsonb, updated_at=now(),
        completed_at=CASE WHEN $6 THEN COALESCE(completed_at,now()) ELSE NULL END
        WHERE couple_id=$1 AND id=$2 AND shopping_list_id=$3 AND kind='collection' AND collection_category='shopping'`, args);
    } else {
      await client.query(`INSERT INTO couple_entries
        (couple_id,id,shopping_list_id,title,details,completed_at,created_by,kind,collection_category,sort_order)
        VALUES ($1,$2,$3,$4,$5::jsonb,CASE WHEN $6 THEN now() END,$7,'collection','shopping',
          COALESCE((SELECT MAX(sort_order)+1 FROM couple_entries WHERE couple_id=$1
            AND kind='collection' AND collection_category='shopping'),0))`, [...args,userId]);
    }
  }
  return {rows:await shoppingRows(client,coupleId)};
}
