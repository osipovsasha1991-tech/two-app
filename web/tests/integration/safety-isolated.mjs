import {Client} from "pg";
import assert from "node:assert/strict";
import {registerReport} from "../../src/lib/safety.mjs";
const c=new Client({user:'postgres',host:'127.0.0.1',database:'two_local_test'});
if(process.env.TWO_SAFETY_TEST!=="isolated") throw Error("Requires disposable Postgres container");
await c.connect();
const q=async(sql,v)=>(await c.query(sql,v)).rows;
const one=async(sql,v)=>(await q(sql,v))[0].id;
const act=async(id,pair,owner)=>{await q("SET LOCAL ROLE two_test_runtime");await q("SELECT set_config('app.user_id',$1,true),set_config('app.couple_id',$2,true),set_config('app.is_owner',$3,true)",[id,pair,owner?"1":"0"])};
try{
await q("BEGIN");
const people=[];
for(const n of ["a","b","x"]) people.push(await one("insert into users(email,password_hash) values($1,'example') returning id",[n+"@example.invalid"]));
const [a,b,x]=people;
const s=await one("insert into couples default values returning id");
await q("insert into couple_members(couple_id,user_id,role) values($1,$2,'owner'),($1,$3,'member')",[s,a,b]);
const photo=await one("insert into couple_photos(couple_id,object_key,content_type,byte_size,created_by) values($1,'couples/test','image/jpeg',1,$2) returning id",[s,b]);
const chat=await one('INSERT INTO messaging.conversations(couple_id,first_user,second_user,first_join,second_join,last_seq,revision) SELECT x.couple_id,x.user_id,y.user_id,x.membership_id,y.membership_id,2,2 FROM couple_members x JOIN couple_members y USING(couple_id) WHERE x.user_id<y.user_id RETURNING id');
await q("INSERT INTO messaging.conversation_keys(conversation_id,kek_version,wrapped) VALUES($1,1,gen_random_bytes(60))",[chat]);
const msg=await one("INSERT INTO messaging.messages(id,conversation_id,sender_id,client_message_id,seq,sealed,changed) VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),1,gen_random_bytes(44),1) returning id",[chat,b]);
for(const [kind,id] of [["photo",photo],["message",msg]]){
const data={kind,id,reason:"abuse"};
await act(x,"",false);assert.equal(await registerReport(c,x,data),null);
await act(b,s,false);assert.equal(await registerReport(c,b,data),null);
await act(a,s,true);const ticket=await registerReport(c,a,data);assert.ok(ticket?.notify,kind);
await q("update safety_reports set notified_at=now() where id=$1",[ticket.id]);
assert.equal((await registerReport(c,a,data)).notify,false);
}
await act(b,s,false);assert.equal((await q("select id from safety_reports")).length,0);
await q("insert into partner_blocks(blocker,blocked) values ($1,$2) on conflict do nothing",[b,a]);
await q("delete from couple_members where user_id=$1",[b]);
for(const [first,second] of [[a,b],[b,a]]){await act(first,s,false);assert.equal((await q("select from partner_blocks where (blocker=$1 and blocked=$2) or (blocker=$2 and blocked=$1)",[first,second])).length,1)}
await q("reset role");assert.ok(await one("select id from messaging.conversations where closed_at is not null"));
console.log("PASS reports, isolation, duplicate, block, closed chat, both directions");
}finally{await q("rollback");await c.end()}
