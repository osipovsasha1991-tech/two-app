import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import ts from "typescript";

const path=new URL("../src/lib/messaging/offline.ts",import.meta.url);
const js=ts.transpile(await readFile(path,"utf8"),{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022})
  .replace("./cards.mjs",new URL("./cards.mjs",path).href);
const {rememberBatch,acknowledgeMessage,closeThread}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));

const empty={scope:"user:pair",membership:"one",pending:[]};
const batch={id:"one",changes:[],messages:[],last:"2",revision:"0",archived:false};
const row=n=>({id:String(n),seq:String(n),text:"Строка "+n,mine:false,files:[],createdAt:"2026-12-29T10:00:00Z"});
const draft={conversation:"one",clientMessageId:"once",text:"Привет",uploads:[]};
const mine={...row(2),mine:true,clientMessageId:draft.clientMessageId,text:draft.text};

test("a poll and a delayed POST acknowledgement converge without duplicating a message or replacing a newer edit",()=>{
  const start=rememberBatch({...empty,pending:[draft]},{...batch,messages:[row(1)]},true);
  const local=acknowledgeMessage(start,draft,mine);
  const received=rememberBatch(local,{...batch,messages:[mine]},false);
  assert.deepEqual(received.thread.messages,[row(1),mine]);
  const edited=rememberBatch(start,{...batch,revision:"1",messages:[{...mine,text:"Исправлено"}]},false);
  assert.equal(edited.pending.length,0);
  assert.equal(acknowledgeMessage(edited,draft,mine).thread.messages[1].text,"Исправлено");
  assert.equal(rememberBatch(edited,batch,true),edited);
});

test("redactions also remove cached quotes and previews, and a fresh read drops stale history",()=>{
  const reply={...row(2),replyId:"1",quote:{text:"Строка 1",mine:false}};
  const start=rememberBatch(empty,{...batch,messages:[row(1),reply]},true);
  const changed=rememberBatch(start,{...batch,revision:"2",changes:[{...row(1),deleted:true,text:""}]},false);
  assert.equal(changed.thread.messages[1].quote,undefined);
  assert.equal(JSON.stringify(changed).includes("Строка 1"),false);
  const newer=rememberBatch(changed,{...batch,revision:"3",messages:[]},true);
  assert.equal(newer.current.preview,"");
  assert.deepEqual(newer.thread.messages,[]);
});

test("the saved window is bounded and closing a chat disables replay for its original recipient",()=>{
  const large=rememberBatch({...empty,pending:[draft]},{...batch,last:"150",messages:Array.from({length:150},(_,i)=>row(i+1))},true);
  assert.equal(large.thread.messages.length,120);
  assert.equal(large.thread.messages[0].seq,"31");
  const closed=closeThread(large,"one");
  assert.ok(closed.pending[0].error);
  assert.equal(closed.thread,undefined);
  const next=rememberBatch(closed,{...batch,id:"two"},true);
  assert.equal(next.pending[0].conversation,"one");
  assert.deepEqual(next.thread.messages,[]);
  assert.equal(acknowledgeMessage(next,draft,mine).thread.messages.length,0);
});
