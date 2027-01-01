import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { randomUUID } from "node:crypto";

const file = new URL("../src/lib/shopping-sync.ts", import.meta.url);
const js = ts.transpile(await readFile(file, "utf8"), {
  module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022,
}).replace("./collection-core.mjs", new URL("./collection-core.mjs", file).href);
const {parseChange,parseRow,projected,reconcile,apply} = await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));

const list={id:randomUUID(), name:"Дом"};
const item=parseRow({id:randomUUID(),listId:list.id,name:"Яблоки",details:{quantity:"2",unit:"кг",currency:"EUR",price:7}});
const purchased={...item,details:{...item.details,purchased:true}};

test("offline projection keeps dependent creates, edits, undo and deletes in order",()=>{
  const pending=[{before:null,after:list},{before:null,after:item},{before:item,after:purchased}];
  assert.deepEqual(projected({rows:[],pending}),[list,purchased]);
  pending.push({before:purchased,after:item},{before:item,after:null},{before:list,after:null});
  assert.deepEqual(projected({rows:[],pending}),[]);
});

test("replay after losing the response never duplicates a list or toggles twice",()=>{
  let rows=[];
  for(const change of [{before:null,after:list},{before:null,after:item},{before:item,after:purchased},
    {before:list,after:{...list,name:"Магазин"}},{before:purchased,after:null}]){
    rows=apply(rows,reconcile(rows,change).change);
    assert.deepEqual(reconcile(rows,change),{});
  }
  assert.equal(rows.length,1);
});

test("partner price and name survive concurrent purchase, conflicting edits require a choice",()=>{
  const remote={...item,name:"Груши",details:{...item.details,price:8}};
  const result=reconcile([list,remote],{before:item,after:purchased});
  assert.deepEqual(result.change.after,{...remote,details:{...remote.details,purchased:true}});
  for(const after of [{...item,name:"Бананы"},null]){
    assert.ok(reconcile([list,remote],{before:item,after}).error);
  }
  assert.ok(reconcile([list],{before:item,after:purchased}).error);
  assert.ok(reconcile([list,item],{before:list,after:null}).error);
  assert.ok(reconcile([list],{before:null,after:{id:randomUUID(),name:"дом"}}).error);
});

test("only confirmed list deletion removes its products, including bought ones, across replay",()=>{
  const other={id:randomUUID(),name:"Другой"};
  const kept={...item,id:randomUUID(),listId:other.id};
  const rows=[list,item,{...purchased,id:randomUUID()},other,kept];
  const change=parseChange({before:list,after:null,deleteItems:true});
  assert.equal(reconcile(rows,{before:list,after:null}).resolution,"not-empty");
  assert.deepEqual(projected({rows,pending:[change]}),[other,kept]);
  assert.deepEqual(reconcile([other,kept],change),{});
  assert.equal(reconcile([{...list,name:"Новое имя"},item],change).resolution,"choose");
  assert.throws(()=>parseChange({before:item,after:null,deleteItems:true}));
  assert.throws(()=>parseChange({before:list,after:null,deleteItems:"true"}));
});

test("rejects cross-list updates, invalid inputs and edits of another entity",()=>{
  for(const after of [{...item,id:randomUUID()},{...item,listId:randomUUID()},{...item,name:" "},
    {...item,details:{price:-1}},{...item,details:{store:"x".repeat(121)}},list]){
    assert.throws(()=>parseChange({before:item,after}));
  }
  assert.throws(()=>parseChange({before:null,after:null}));
  assert.ok(reconcile([],{before:null,after:item}).error);
});
