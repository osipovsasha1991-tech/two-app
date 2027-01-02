import type {PoolClient} from "pg";
import {digest,identity} from "./offline-server";
import {ContactError} from "./contact-server";
import {isUuid} from "./image-upload";

// Swift can encode dictionary keys in a different order after a restart.
function canonical(value:unknown):string {
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  if(value&&typeof value==="object")return "{"+Object.keys(value).sort().map(k=>
    JSON.stringify(k)+":"+canonical((value as Record<string,unknown>)[k])).join(",")+"}";
  return JSON.stringify(value);
}

// Invoked inside the same transaction as the business operation. Old clients
// without the offline headers retain their existing API and receipt format.
export async function socialReceipt(db:PoolClient,request:Request,actor:string,body:Record<string,unknown>|null){
  const scope=request.headers.get("X-Two-Scope"),key=request.headers.get("X-Two-Operation");
  if(!scope&&!key&&!request.headers.has("X-Two-Membership"))return;
  const who=await identity(db,actor,!!key);
  if(!who||who.scope!==scope||who.membership!==request.headers.get("X-Two-Membership"))
    throw new ContactError("Аккаунт или состав пары изменился. Откройте раздел заново.",403);
  if(!key&&!body)return;
  if(!key||!isUuid(key)||body?.account!==actor||body.request!==key)throw new ContactError("Не удалось проверить изменение.",409);
  const hash=digest(canonical([who.membership,new URL(request.url).pathname,body]));
  const {rows:[receipt]}=await db.query("SELECT request_hash,result_id FROM offline_receipts WHERE user_id=$1 AND operation_id=$2",[actor,key]);
  if(receipt&&receipt.request_hash!==hash)throw new ContactError("Это изменение уже отправлено с другими данными.",409);
  return {duplicate:!!receipt,room:receipt?.result_id as string|undefined,
    async save(room?:string){
      if(!receipt)await db.query(`INSERT INTO offline_receipts(user_id,operation_id,membership_id,request_hash,result_id)
        VALUES($1,$2,$3,$4,$5)`,[actor,key,who.own,hash,room??null]);
    }};
}
