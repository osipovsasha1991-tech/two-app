import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { contactLookup, contactProfile } from "./contact-input.mjs";
import { unsafeText } from "./safety.mjs";

type Input = Record<string, unknown>;
export class ContactError extends Error {
  constructor(message="Карточка недоступна. Проверьте имя или запросите новую ссылку.", readonly status=404) {
    super(message);
  }
}
function check(value:unknown): asserts value {
  if (!value) throw new ContactError();
}
const digest=(code:string)=>createHash("sha256").update(code).digest("hex");

// Caller already opened the session-bound transaction. Never serialize database identities of other users.
export async function directory(db:PoolClient, actor:string) {
  const mine=await db.query(`SELECT name,avatar,coalesce(handle,'') AS handle,inbox,
    EXISTS(SELECT FROM contact_invitations WHERE owner_id=$1 AND expires_at>now()) AS active,
    (SELECT count(*)=2 FROM couple_members WHERE couple_id::text=current_setting('app.couple_id',true)) AS paired
    FROM contact_cards WHERE user_id=$1`,[actor]);
  if (!mine.rowCount) return {account:actor,profile:null,hasLink:false,canPair:false,contacts:[],blocked:[]};
  const {active,paired,...profile}=mine.rows[0];
  const edges=await db.query(`SELECT e.id,c.name,c.avatar,CASE WHEN c.inbox='open' THEN c.handle END AS handle,
    CASE WHEN e.state='friend' THEN 'friend' WHEN e.recipient=$1 THEN 'incoming' ELSE 'outgoing' END AS kind,
    mine.edge_id IS NOT NULL AS "sharePair", theirs.couple_id AS grouping
    FROM contact_edges e JOIN contact_cards c ON c.user_id=CASE WHEN e.sender=$1 THEN e.recipient ELSE e.sender END
    LEFT JOIN contact_pair_shares mine ON mine.edge_id=e.id AND mine.owner_id=$1
    LEFT JOIN contact_pair_shares theirs ON theirs.edge_id=e.id AND theirs.viewer=$1
    WHERE $1 IN(e.sender,e.recipient) AND (e.state='friend' OR (e.state='pending' AND e.expires_at>now()))
    ORDER BY c.name,e.id`,[actor]);
  const groups=new Map<string,string[]>();
  for (const row of edges.rows) if(row.grouping) groups.set(row.grouping,[...groups.get(row.grouping)??[],row.id]);
  const contacts=edges.rows.map(({grouping,...card})=>{
    const group=groups.get(grouping);
    return {...card, partnerId:group?.length===2?group.find(id=>id!==card.id):undefined};
  });
  const blocked=await db.query("SELECT id,name,avatar FROM contact_blocks WHERE blocker=$1 ORDER BY name,id",[actor]);
  return {account:actor,profile,hasLink:active,canPair:paired,contacts,blocked:blocked.rows};
}

// Lock in the same order for simultaneous requests, blocks, changes of visibility and redemption.
async function lock(db:PoolClient,...ids:string[]) {
  for(const id of [...new Set(ids)].sort()) {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('contact:'||$1::text,0))",[id]);
  }
}

async function resolve(db:PoolClient,actor:string,input:unknown) {
  const target=contactLookup(input);
  check(target);
  const hash=target.code?digest(target.code):"";
  await db.query("SELECT set_config('app.contact_handle',$1,true),set_config('app.contact_digest',$2,true)",[target.handle??"",hash]);
  const {rows:[row]}=await db.query(`SELECT c.user_id,c.id,c.name,c.avatar,CASE WHEN c.inbox='open' THEN c.handle END AS handle
    FROM contact_cards c WHERE c.user_id<>$1 AND (
      (c.inbox='open' AND c.handle=$2) OR
      (c.inbox<>'closed' AND EXISTS (SELECT FROM contact_invitations i WHERE i.owner_id=c.user_id
        AND i.digest=$3 AND i.expires_at>clock_timestamp())))
    AND NOT EXISTS (SELECT FROM contact_edges e WHERE $1 IN(e.sender,e.recipient)
      AND c.user_id IN(e.sender,e.recipient) AND (e.state='friend' OR e.expires_at>now()))`,[actor,target.handle??null,hash]);
  check(row);
  return row;
}

async function settings(db:PoolClient,actor:string,input:Input) {
  if(input.action==="save"){
    const card=contactProfile(input.profile);
    if("previous" in input){
      const known=(await directory(db,actor)).profile;
      const prior=contactProfile(input.previous);
      if(known?!prior||known.name!==prior.name||known.inbox!==prior.inbox||known.handle!==prior.handle||known.avatar!==prior.avatar:input.previous!==null)
        throw new ContactError("Настройки изменены на другом устройстве. Сверьте их перед сохранением.",409);
    }
    if (!card || unsafeText(card.name)) throw new ContactError("Проверьте имя, значок и @username из 3–24 латинских букв, цифр или знаков _.",400);
    await db.query(`INSERT INTO contact_cards(user_id,name,avatar,handle,inbox) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(user_id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,handle=excluded.handle,inbox=excluded.inbox`,
      [actor,card.name,card.avatar,card.handle||null,card.inbox]);
    if (card.inbox==="closed") {
      await db.query("DELETE FROM contact_invitations WHERE owner_id=$1",[actor]);
      await db.query("DELETE FROM contact_edges WHERE recipient=$1 AND state='pending'",[actor]);
    }
  }
  if(input.action==="issue"){
    const code=typeof input.localCode==="string"&&/^[a-f0-9]{64}$/.test(input.localCode)?input.localCode:randomBytes(32).toString("hex");
    check((await db.query(`INSERT INTO contact_invitations(owner_id,digest,expires_at)
      SELECT user_id,$2,now()+interval '24 hours' FROM contact_cards WHERE user_id=$1 AND inbox<>'closed'
      ON CONFLICT(owner_id) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`,[actor,digest(code)])).rowCount);
    return {code};
  }
  if(input.action==="revoke")await db.query("DELETE FROM contact_invitations WHERE owner_id=$1",[actor]);
  if(input.action==="unblock")await db.query("DELETE FROM contact_blocks WHERE id=$1 AND blocker=$2",[input.id,actor]);
  return {};
}

async function relationship(db:PoolClient,actor:string,id:unknown) {
  const {rows:[edge]}=await db.query(`SELECT e.sender,e.recipient,e.state,c.user_id AS other,c.name,c.avatar
    FROM contact_edges e JOIN contact_cards c ON c.user_id=CASE WHEN e.sender=$1 THEN e.recipient ELSE e.sender END
    WHERE e.id=$2 AND $1 IN(e.sender,e.recipient) AND (e.state='friend' OR (e.state='pending' AND e.expires_at>now()))`,[actor,id]);
  check(edge);
  return edge;
}

export async function changeContacts(db:PoolClient,actor:string,input:Input){
  if(input.account!==actor)throw new ContactError("Аккаунт изменился. Откройте контакты заново.",409);
  if(["save","issue","revoke","unblock"].includes(String(input.action))){
    await lock(db,actor);
    return settings(db,actor,input);
  }
  if(input.action==="lookup"||input.action==="request"){
    check((await db.query("SELECT 1 FROM contact_cards WHERE user_id=$1",[actor])).rowCount);
    const {user_id:other,...preview}=await resolve(db,actor,input.input);
    if(input.action==="lookup")return {preview};
    await lock(db,actor,other);
    const current=await resolve(db,actor,input.input);
    check(current.user_id===other && current.id===input.id);
    const target=contactLookup(input.input);
    if(target?.code){
      check((await db.query("DELETE FROM contact_invitations WHERE owner_id=$1 AND digest=$2 AND expires_at>clock_timestamp()",
        [other,digest(target.code)])).rowCount);
    }
    await db.query(`DELETE FROM contact_edges WHERE $1 IN(sender,recipient) AND $2 IN(sender,recipient)
      AND expires_at<=now()`,[actor,other]);
    await db.query("INSERT INTO contact_edges(sender,recipient,state,expires_at) VALUES($1,$2,'pending',now()+interval '7 days')",[actor,other]);
    return {};
  }
  const id=input.id;
  const {other}=await relationship(db,actor,id);
  await lock(db,actor,other);
  const row=await relationship(db,actor,id);
  switch(input.action){
    case "accept":
    case "decline":
      check(row.state==="pending"&&row.recipient===actor);
      await db.query(input.action==="accept"?
        "UPDATE contact_edges SET state='friend',expires_at=NULL WHERE id=$1":
        "UPDATE contact_edges SET state='declined',expires_at=now()+interval '24 hours' WHERE id=$1",[id]);
      break;
    case "block":
      await db.query("INSERT INTO contact_blocks(blocker,blocked,name,avatar) VALUES($1,$2,$3,$4)",[actor,other,row.name,row.avatar]);
      await db.query("DELETE FROM contact_edges WHERE id=$1",[id]);
      break;
    case "remove":
    case "cancel":
      check(input.action==="remove"?row.state==="friend":row.state==="pending"&&row.sender===actor);
      await db.query("DELETE FROM contact_edges WHERE id=$1",[id]);
      break;
    case "pair":
      check(row.state==="friend");
      if(input.enabled){
        check((await db.query(`INSERT INTO contact_pair_shares(edge_id,owner_id,viewer,membership_id,couple_id)
          SELECT $1,$2,$3,m.membership_id,m.couple_id FROM couple_members m
          WHERE m.user_id=$2 AND EXISTS(SELECT FROM couple_members p WHERE p.couple_id=m.couple_id AND p.user_id<>m.user_id)
          ON CONFLICT DO NOTHING`,[id,actor,other])).rowCount);
      } else await db.query("DELETE FROM contact_pair_shares WHERE edge_id=$1 AND owner_id=$2",[id,actor]);
      break;
    case "report":
      await db.query(`INSERT INTO safety_reports(reporter,subject_id,kind,item_id,reason)
        VALUES($1,$2,'contact',$3,'spam') ON CONFLICT(reporter,kind,item_id) DO NOTHING`,[actor,other,id]);
      break;
    default:throw new ContactError();
  }
  return {};
}
