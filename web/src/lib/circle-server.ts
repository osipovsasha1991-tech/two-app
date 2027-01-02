import {randomUUID} from "node:crypto";
import type {PoolClient} from "pg";
import {unsafeText} from "./safety.mjs";
import {ContactError,directory} from "./contact-server";
import {decrypt,encrypt,keyring,unwrap,wrap} from "./messaging/crypto.mjs";
import {meetingTimes,settlements} from "./circle-math.mjs";

type Data=Record<string,unknown>;
const modes=["event","poll","direct","group","album","trip","list","gifts","cost"];
const text=(value:unknown,max=120)=>{
  requireValue(typeof value==="string"&&value.trim()&&value.length<=max&&!value.includes("\0")&&!unsafeText(value),"Проверьте текст и его длину.");
  return value.trim();
};
function requireValue(value:unknown,message="Действие недоступно. Обновите раздел.",status=400):asserts value{
  if(!value)throw new ContactError(message,status);
}
export function uuid(value:unknown):value is string {
  return typeof value==="string"&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}
function ids(value:unknown,max:number){
  requireValue(Array.isArray(value)&&value.length<=max&&new Set(value).size===value.length&&value.every(uuid));
  return value as string[];
}
const me="current_setting('app.user_id',true)";
const rooms=`SELECT r.id,CASE WHEN r.kind='direct' THEN CASE WHEN r.host=$1 THEN
    (SELECT label FROM circle_seats g WHERE g.room=r.id AND g.member<>g.host) ELSE r.organizer END ELSE r.title END AS title,r.organizer,r.kind,r.place,r.dates,r.version,r.additions,
  (r.future_album IS NOT NULL) AS future,s.answer,s.id AS seat,s.host=s.member AS owner,
  s.joined IS NOT NULL AS chatting,s.votes,
  CASE WHEN s.answer='yes' THEN md5(concat_ws(':',s.joined,
    (SELECT string_agg(p.seat::text,',' ORDER BY p.seat) FROM circle_people p WHERE p.room=r.id),
    (SELECT string_agg(m.id::text,',' ORDER BY m.id) FROM circle_media m WHERE m.room=r.id))) END AS access,
  EXISTS(SELECT FROM circle_notes n WHERE n.room=r.id AND n.kind='message' AND n.author<>s.id
    AND n.created_at>coalesce(s.seen,s.joined)) AS unread
  FROM circle_rooms r JOIN circle_seats s ON s.room=r.id WHERE s.member=$1`;

async function access(db:PoolClient,actor:string,id:unknown){
  requireValue(uuid(id));
  const {rows:[r]}=await db.query(`SELECT r.*,s.id AS seat,s.answer,s.joined,s.votes,s.member=s.host AS owner
    FROM circle_rooms r JOIN circle_seats s ON s.room=r.id WHERE r.id=$1 AND s.member=$2`,[id,actor]);
  requireValue(r,"Приглашение закрыто или доступ отозван.",404);
  return r;
}
type Room=Awaited<ReturnType<typeof access>>;
async function people(db:PoolClient,id:string){
  return (await db.query("SELECT seat AS id,label AS name,chatting FROM circle_people WHERE room=$1 ORDER BY seat",[id])).rows;
}
function key(r:Room){return unwrap(keyring(),r.id,r.kek_version,r.wrapped)}
async function details(db:PoolClient,actor:string,id:string){
  const r=await access(db,actor,id);
  const guests=r.owner?(await db.query("SELECT id,label AS name,answer,votes FROM circle_seats WHERE room=$1 AND member<>host ORDER BY label,id",[id])).rows:[];
  if(r.answer!=="yes")return {guests,members:[],notes:[],photos:[],debts:[]};
  const members=await people(db,id);
  const {rows:photos}=await db.query("SELECT id,author FROM circle_media WHERE room=$1 ORDER BY id",[id]);
  const {rows}=await db.query(`SELECT n.id,n.author,n.kind,n.body,n.created_at AS time,
    ARRAY(SELECT seat FROM circle_marks m WHERE m.note=n.id AND (NOT m.gift OR NOT $3) ORDER BY seat) AS marks
    FROM circle_notes n WHERE n.room=$1 AND (n.kind<>'message' OR n.id IN (
      SELECT id FROM circle_notes WHERE room=$1 AND kind='message' AND created_at >= $2 ORDER BY created_at DESC,id DESC LIMIT 500
    )) ORDER BY created_at DESC,id DESC`,[id,r.joined,r.owner]);
  const dek=key(r);
  const notes=rows.reverse().map(({body,...n})=>({...n,...JSON.parse(decrypt(dek,id,n.id,n.author,1,body))}));
  const debts=settlements(notes.filter(n=>n.kind==="expense"));
  return {guests,members,notes,photos,debts};
}
export async function circles(db:PoolClient,actor:string,id?:string){
  const {rows}=await db.query(rooms+" ORDER BY r.created_at DESC,r.id",[actor]);
  return {account:actor,rooms:rows,...(id?{detail:await details(db,actor,id)}:{})};
}
export async function options(db:PoolClient,actor:string,album?:string){
  const {contacts,profile}=await directory(db,actor);
  const friends=contacts.filter(c=>c.kind==="friend");
  const {rows:[partner]}=await db.query(`SELECT b.membership_id AS id FROM couple_members a
    JOIN couple_members b USING(couple_id) WHERE a.user_id=$1 AND b.user_id<>a.user_id
    AND NOT EXISTS(SELECT FROM contact_blocks WHERE b.user_id IN (blocker,blocked))
    AND NOT EXISTS(SELECT FROM partner_blocks WHERE b.user_id IN (blocker,blocked))`,[actor]);
  if(partner)friends.push({id:partner.id,name:"Мой партнёр",avatar:"♡",ownPartner:true});
  const {rows:albums}=await db.query(`SELECT id,title FROM couple_albums WHERE couple_id::text=current_setting('app.couple_id',true)
    AND (visibility='shared' OR owner_user_id=$1) ORDER BY created_at DESC`,[actor]);
  const {rows:lists}=await db.query("SELECT id,name AS title FROM couple_shopping_lists WHERE couple_id::text=current_setting('app.couple_id',true) ORDER BY name");
  const {rows:wishes}=await db.query("SELECT id,title FROM wishlist_items WHERE owner_user_id=$1 ORDER BY priority LIMIT 100",[actor]);
  if(album)requireValue(uuid(album));
  const {rows:images}=await db.query(`SELECT p.id FROM couple_photos p WHERE p.owner_user_id=$1 AND ($2::uuid IS NULL
    OR EXISTS(SELECT FROM couple_album_photos a WHERE a.photo_id=p.id AND a.album_id=$2)) ORDER BY p.created_at DESC,p.id LIMIT 500`,[actor,album||null]);
  return {account:actor,ready:!!profile,friends,albums,lists,wishes,images};
}
async function publish(db:PoolClient,actor:string,r:Room,i:Data){
  requireValue(r.answer==="yes"&&(r.owner||r.additions)&&["album","trip","event"].includes(r.kind));
  const all=i.all===true;
  const selected=ids(i.photos??[],500);
  if(i.album)requireValue(uuid(i.album));
  requireValue(all?r.owner&&i.album&&r.kind==="album":selected.length>0,"Выберите свои фотографии.");
  if(all&&i.albumSnapshot!==undefined){
    const captured=ids(i.albumSnapshot,500);
    const current=await db.query(`SELECT p.id FROM couple_photos p JOIN couple_album_photos a ON a.photo_id=p.id
      WHERE p.owner_user_id=$1 AND a.album_id=$2 ORDER BY p.id LIMIT 501`,[actor,i.album]);
    requireValue(captured.sort().join()===current.rows.map(p=>p.id).join(),"Альбом изменился. Выберите снимки ещё раз.",409);
  }
  const result=await db.query(`INSERT INTO circle_media(room,author,membership,source,album,photo,object_key,thumb)
    SELECT $1,$2,m.membership_id,p.couple_id,$3,p.id,p.object_key,p.thumbnail_key
    FROM couple_photos p JOIN couple_members m ON m.couple_id=p.couple_id AND m.user_id=p.owner_user_id
    WHERE p.owner_user_id=$4 AND ($5 OR p.id=ANY($6::uuid[])) AND ($7::uuid[] IS NULL OR p.id=ANY($7::uuid[])) AND ($3::uuid IS NULL OR EXISTS(
      SELECT FROM couple_album_photos a WHERE a.album_id=$3 AND a.photo_id=p.id))
    ON CONFLICT DO NOTHING`,[r.id,r.seat,i.album||null,actor,all,selected,all?i.albumSnapshot??null:null]);
  requireValue(result.rowCount||all&&i.future===true,"Нет новых доступных снимков вашего авторства.");
}
async function presence(db:PoolClient,seat:string){
  await db.query(`INSERT INTO circle_people(room,seat,label,chatting)
    SELECT room,id,label,joined IS NOT NULL FROM circle_seats WHERE id=$1 AND answer='yes'
    ON CONFLICT(seat) DO UPDATE SET chatting=excluded.chatting,label=excluded.label`,[seat]);
}

async function create(db:PoolClient,actor:string,i:Data){
  const guests=ids(i.guests,32);
  const kind=text(i.kind,12);
  requireValue(modes.includes(kind)&&guests.length>0&&(kind!=="direct"||guests.length===1),"Выберите получателей.");
  const dates=meetingTimes(i.dates??[]);
  requireValue(dates&&(kind==="poll"?dates.length>=2:dates.length===(kind==="event"?1:0)),"Проверьте варианты дат.");
  const future=kind==="album"&&i.all===true&&i.future===true;
  if(future)requireValue(uuid(i.album));
  const {rows:[card]}=await db.query("SELECT name FROM contact_cards WHERE user_id=$1",[actor]);
  requireValue(card,"Сначала заполните карточку для друзей.");
  const {rows:targets}=await db.query(`SELECT e.id,c.user_id,c.name,NULL::uuid AS own FROM contact_edges e
    JOIN contact_cards c ON c.user_id=CASE WHEN e.sender=$1 THEN e.recipient ELSE e.sender END
    WHERE e.state='friend' AND $1 IN(e.sender,e.recipient) AND e.id=ANY($2::uuid[])
    UNION ALL SELECT b.membership_id,b.user_id,'Партнёр',a.membership_id FROM couple_members a JOIN couple_members b USING(couple_id)
    WHERE a.user_id=$1 AND b.user_id<>$1 AND b.membership_id=ANY($2::uuid[])
      AND NOT EXISTS(SELECT FROM contact_blocks WHERE b.user_id IN (blocker,blocked))
      AND NOT EXISTS(SELECT FROM partner_blocks WHERE b.user_id IN (blocker,blocked))`,[actor,guests]);
  requireValue(targets.length===guests.length&&new Set(targets.map(t=>t.user_id)).size===guests.length,
    "Состав гостей изменился или один человек выбран дважды.",409);
  const direct=kind==="direct"?targets[0]:null;
  if(direct){
    requireValue(!direct.own,"Для партнёра используйте чат пары.");
    const {rows:[existing]}=await db.query("SELECT id FROM circle_rooms WHERE direct_edge=$1",[direct.id]);
    if(existing)return existing.id;
  }
  const id=randomUUID(),ring=keyring();
  const title=direct?"Личный чат":text(i.title,180);
  await db.query(`INSERT INTO circle_rooms(id,host,organizer,title,kind,place,dates,wrapped,kek_version,direct_edge,future_album,additions)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[id,actor,card.name,title,kind,
    i.place?text(i.place,240):"",dates,wrap(ring,id),ring.version,direct?.id??null,future?i.album:null,i.additions===true]);
  await db.query(`INSERT INTO circle_seats(room,host,member,label,answer,joined,votes) VALUES($1,$2,$2,$3,'yes',clock_timestamp(),$4)`,[id,actor,card.name,dates]);
  const r=await access(db,actor,id);
  await presence(db,r.seat);
  for(const t of targets){
    await db.query(`INSERT INTO circle_seats(room,host,member,label,answer,edge,partner,own_membership)
      VALUES($1,$2,$3,$4,'waiting',$5,$6,$7)`,[id,actor,t.user_id,t.name,t.own?null:t.id,t.own?t.id:null,t.own]);
  }
  if(kind==="album")await publish(db,actor,r,i);
  if(kind==="gifts"){
    const wishes=ids(i.wishes??[],100);
    const {rows}=await db.query("SELECT title FROM wishlist_items WHERE owner_user_id=$1 AND id=ANY($2::uuid[])",[actor,wishes]);
    requireValue(rows.length===wishes.length);
    for(const wish of rows)await post(db,r,{type:"gift",body:wish.title});
  }
  return id;
}

async function post(db:PoolClient,r:Room,i:Data){
  const type=text(i.type,12);
  const body=text(i.body,type==="message"?4000:type==="item"?100:240);
  const content:Data={text:body};
  const valid=type==="message"?r.joined&&r.kind!=="gifts":
    type==="gift"?r.kind==="gifts"&&r.owner:
    type==="item"?["list","event","trip"].includes(r.kind):
    type==="expense"?["cost","event","trip"].includes(r.kind):
    ["booking","route"].includes(type)&&r.kind==="trip";
  requireValue(valid);
  if(type==="expense"){
    const members=(await people(db,r.id)).map(p=>p.id);
    const units=ids(i.units,33);
    requireValue(typeof i.amount==="number"&&Number.isSafeInteger(i.amount)&&i.amount>0&&i.amount<=10000000000&&
      units.length>=2&&units.includes(r.seat)&&units.every(u=>members.includes(u)),"Укажите сумму и плательщиков, включая себя.");
    Object.assign(content,{amount:i.amount,units,payer:r.seat});
  }
  if(type==="message"){
    const actual=(await people(db,r.id)).filter(p=>p.chatting).map(p=>p.id).sort();
    requireValue(actual.length>1&&actual.join()===ids(i.audience,33).sort().join(),"Состав чата изменился. Проверьте участников.",409);
  }
  const id=uuid(i.request)?i.request:randomUUID();
  await db.query("INSERT INTO circle_notes(id,room,author,kind,body) VALUES($1,$2,$3,$4,$5)",
    [id,r.id,r.seat,type,encrypt(key(r),r.id,id,r.seat,1,JSON.stringify(content))]);
}
async function shopping(db:PoolClient,r:Room,i:Data){
  requireValue(uuid(i.target)&&uuid(i.list));
  const {rows:[item]}=await db.query(`SELECT n.* FROM circle_notes n JOIN circle_marks m ON m.note=n.id
    WHERE n.room=$1 AND n.id=$2 AND n.kind='item' AND m.seat=$3`,[r.id,i.target,r.seat]);
  requireValue(item);
  const {text:title}=JSON.parse(decrypt(key(r),r.id,item.id,item.author,1,item.body));
  const row=await db.query(`INSERT INTO couple_entries(couple_id,id,shopping_list_id,title,details,created_by,kind,collection_category,sort_order)
    SELECT l.couple_id,$1,l.id,$2,jsonb_build_object('listName',l.name,'shoppingListId',l.id,'purchased',false),
    m.user_id,'collection','shopping',0 FROM couple_shopping_lists l JOIN couple_members m USING(couple_id)
    WHERE l.id=$3 AND m.user_id::text=`+me,[randomUUID(),title,i.list]);
  requireValue(row.rowCount);
}
async function edit(db:PoolClient,actor:string,i:Data,id:string){
  const r=await access(db,actor,id);
  requireValue(i.version===r.version,"Встреча изменилась. Обновите приглашение и подтвердите ещё раз.",409);
  if(i.seat!==undefined)requireValue(i.seat===r.seat,"Состав участников изменился. Проверьте приглашение.",409);
  if(i.before!==undefined)requireValue(i.before===r.answer,"Ваш ответ изменился на другом устройстве.",409);
  if(i.participants!==undefined){
    const current=(await people(db,id)).map(p=>p.id).sort();
    requireValue(ids(i.participants,33).sort().join()===current.join(),"Состав участников изменился. Проверьте получателей.",409);
  }
  if(i.action==="cancel"||i.action==="revoke"||i.action==="move"||i.action==="freeze"){
    requireValue(r.owner);
    if(i.action==="cancel"){await db.query("DELETE FROM circle_rooms WHERE id=$1",[id]);return}
    if(i.action==="freeze"){await db.query("UPDATE circle_rooms SET future_album=NULL WHERE id=$1",[id]);return}
    if(i.action==="revoke"){
      requireValue(uuid(i.target)&&i.target!==r.seat&&r.kind!=="direct");
      await db.query("DELETE FROM circle_seats WHERE room=$1 AND id=$2",[id,i.target]);return;
    }
    const dates=meetingTimes(i.dates);
    requireValue(["event","poll"].includes(r.kind)&&dates?.length===1&&(r.kind!=="poll"||r.dates.includes(dates[0])));
    await db.query("UPDATE circle_rooms SET kind='event',dates=$2,place=$3,version=version+1 WHERE id=$1",[id,dates,i.place?text(i.place,240):""]);
    await db.query("DELETE FROM circle_people WHERE room=$1 AND seat<>$2",[id,r.seat]);
    await db.query("UPDATE circle_seats SET answer='waiting',votes='{}',joined=NULL WHERE room=$1 AND member<>host",[id]);return;
  }
  if(i.action==="answer"||i.action==="vote"){
    requireValue(!r.owner);
    const voting=i.action==="vote";
    const answer=voting?"yes":text(i.answer,8);
    const votes=voting?meetingTimes(i.dates):[];
    requireValue(["yes","no","maybe"].includes(answer)&&votes&&(!voting||r.kind==="poll"&&votes.every(d=>r.dates.includes(d))));
    if(answer!=="yes"){
      await db.query("DELETE FROM circle_people WHERE seat=$1",[r.seat]);
      await db.query("DELETE FROM circle_marks WHERE seat=$1",[r.seat]);
      await db.query("DELETE FROM circle_media WHERE author=$1",[r.seat]);
    }
    await db.query(`UPDATE circle_seats SET answer=$2,votes=$3,
      joined=CASE WHEN $2<>'yes' THEN NULL WHEN $4 THEN coalesce(joined,clock_timestamp()) ELSE joined END,
      label=coalesce((SELECT name FROM contact_cards WHERE user_id=$5),label) WHERE id=$1`,
      [r.seat,answer,votes,["direct","group"].includes(r.kind),actor]);
    if(answer==="yes")await presence(db,r.seat);
    return;
  }
  requireValue(r.answer==="yes");
  if(i.action==="chat"){
    requireValue(typeof i.enabled==="boolean"&&r.kind!=="gifts");
    await db.query("UPDATE circle_seats SET joined=CASE WHEN $2 THEN coalesce(joined,clock_timestamp()) ELSE NULL END WHERE id=$1",[r.seat,i.enabled]);
    await presence(db,r.seat);return;
  }
  if(i.action==="read"){await db.query("UPDATE circle_seats SET seen=clock_timestamp() WHERE id=$1",[r.seat]);return}
  if(i.action==="post")return post(db,r,i);
  if(i.action==="copy")return shopping(db,r,i);
  if(i.action==="photos")return publish(db,actor,r,i);
  requireValue(uuid(i.target));
  if(i.action==="unshare"){
    await db.query("DELETE FROM circle_media WHERE room=$1 AND id=$2 AND (author=$3 OR $4)",[id,i.target,r.seat,r.owner]);return;
  }
  if(i.action==="erase"){
    await db.query("DELETE FROM circle_notes WHERE room=$1 AND id=$2 AND author=$3",[id,i.target,r.seat]);return;
  }
  requireValue(i.action==="mark"&&typeof i.enabled==="boolean");
  const {rows:[note]}=await db.query("SELECT kind FROM circle_notes WHERE id=$1 AND room=$2",[i.target,id]);
  requireValue(note&&(note.kind==="item"||note.kind==="gift"&&!r.owner));
  if(!i.enabled){await db.query("DELETE FROM circle_marks WHERE seat=$1 AND note=$2",[r.seat,i.target]);return}
  if(note.kind==="gift"){
    const taken=!!(await db.query("SELECT FROM circle_marks WHERE note=$1",[i.target])).rowCount;
    requireValue(taken===(i.join===true),"Бронь изменилась. Обновите список.",409);
  }
  await db.query("INSERT INTO circle_marks(room,note,seat,gift) VALUES($1,$2,$3,$4)",[id,i.target,r.seat,note.kind==="gift"]);
}

export async function change(db:PoolClient,actor:string,i:Data){
  requireValue(i.account===actor&&uuid(i.request),"Аккаунт изменился. Откройте раздел заново.",409);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('circle-action:'||$1,0))",[i.request]);
  const {rows:[done]}=await db.query("SELECT room FROM circle_receipts WHERE actor=$1 AND request=$2",[actor,i.request]);
  let id=done?.room;
  if(!id){
    if(i.action==="create")id=await create(db,actor,i);
    else{
      requireValue(uuid(i.room));id=i.room;
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('circle-room:'||$1,0))",[id]);
      await edit(db,actor,i,id);
    }
    await db.query("INSERT INTO circle_receipts(actor,request,room) VALUES($1,$2,$3)",[actor,i.request,id]);
  }
  return i.action==="cancel"?undefined:id;
}
