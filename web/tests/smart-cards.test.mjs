import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {reference,labels,present,encodeCard,unpack,safeLink} from "../src/lib/messaging/cards.mjs";
import {encrypt,decrypt,validText} from "../src/lib/messaging/crypto.mjs";

const id=randomUUID(), startsAt="2026-12-20T14:00:00.000Z";
for(const type of Object.keys(labels)){
  test("reference projection · "+type,()=>{
    const ref=reference({type,id,v:1});
    const row={type,id,title:"Место встречи",startsAt,recurrence:{frequency:"none"},details:{},timeZone:"Europe/Moscow",url:"https://example.invalid",amount:"123.4500",currency:"RUB",booking:"never",planner_user_id:"never"};
    const card=present(row,ref);
    assert.equal(card.title,row.title);
    assert.equal(JSON.stringify(card).includes("never"),false);
    assert.equal(present(null,ref),null);
    assert.equal(present({...row,id:randomUUID()},ref),null);
    assert.equal(present({...row,title:"Новое"},ref).title,"Новое");
    const plain=encodeCard(ref,"Увидимся");
    assert.equal(validText(plain),false);
    assert.equal(plain.includes(row.title),false);
    const key=randomBytes(32),args=[key,randomUUID(),randomUUID(),randomUUID(),"2"];
    const bytes=encrypt(...args,plain);
    assert.ok(!bytes.includes(id)&&!bytes.includes("Увидимся"));
    assert.deepEqual(unpack(decrypt(...args,bytes)),{card:ref,text:"Увидимся"});
    assert.throws(()=>decrypt(...[key,randomUUID(),...args.slice(2)],bytes));
  });
}
test("strict references, no unsupported schemes or raw future data",()=>{
  for(const type of ["constructor","__proto__","private","booking","invite","copy"])assert.equal(reference({type,id,v:1}),null);
  for(const invalid of [{v:2},{id:"bad"},{title:"not allowed"},{anchor:startsAt}])assert.equal(reference({type:"photo",id,v:1,...invalid}),null);
  assert.deepEqual(unpack("Обычный текст"),{text:"Обычный текст"});
  assert.deepEqual(unpack("\0"),{text:""});
  assert.equal(unpack(encodeCard({type:"photo",id,v:2},"hidden")).text,"Объект больше недоступен");
  for(const url of ["javascript:alert(1)","file:///tmp","https://user@example.com","data:text/plain,x","http://example.org"])assert.equal(safeLink(url),undefined);
});
test("recurring calendar anchor survives an override, cancelled instance disappears",()=>{
  const ref={type:"event",id,v:1,anchor:startsAt};
  const row={type:"event",id,title:"Серия",startsAt,timeZone:"Europe/Moscow",recurrence:{frequency:"daily",interval:1}};
  const override={startsAt:"2026-12-24T11:00:00.000Z",title:"Перенос"};
  const card=present({...row,overrides:[{occurrenceStart:startsAt,override}]},ref);
  assert.equal(card.title,override.title);
  assert.equal(card.date,override.startsAt);
  assert.equal(card.ref.anchor,startsAt);
  assert.match(card.info,/14:00/);
  assert.equal(present({...row,exceptions:[startsAt]},ref),null);
});

test("a shared visit with PostgreSQL millisecond precision resolves before, during and after its end", () => {
  const ref = { type: "event", id, v: 1 };
  const start = "2026-12-27T16:00:00.756Z";
  const end = "2026-12-27T17:00:00.756Z";
  const row = { type:"event", id, title:"Приём", startsAt:new Date(start), endsAt:new Date(end),
    recurrence:{frequency:"none"}, timeZone:"Europe/Moscow" };
  for (const instant of ["2026-12-26T14:00Z", "2026-12-27T16:15Z", end, "2027-01-10T18:00Z"]) {
    const card = present(row,ref,Date.parse(instant));
    assert.equal(card?.date,start);
    assert.equal(card?.title,row.title);
    if (Date.parse(instant) >= Date.parse(end)) assert.match(card.info,/Завершено/);
  }
  assert.equal(present(null,ref),null);
  assert.equal(present({...row, exceptions:[start]},ref),null);
  assert.equal(present({...row, endsAt:null},ref)?.date,start);
});
