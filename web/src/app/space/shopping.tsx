"use client";

import {useRef, useState, type FormEvent} from "react";
import AppDialog from "@/components/app-dialog";
import {ShareButton} from "./smart-cards";
import {formatCurrencyAmount} from "@/lib/finance-core.mjs";
import styles from "./shopping.module.css";

import {isItem, target, type Item, type Row, type Change} from "@/lib/shopping-sync";
import {useShopping} from "./shopping-provider";
import {useUpdateBlocker} from "../pwa-activity";

type List = {id:string; name:string; itemCount:number; purchasedCount:number};
type Editor = {kind:"list"|"item"; item?:Item; list?:List; remove?:boolean; rename?:boolean};
const all="/space?tab=collection&module=shopping";
const bought=(item:Item)=>Boolean(item.details.purchased);
const quantity=(item?:Item)=>[item?.details.quantity,item?.details.unit].filter(Boolean).join(" ");
const paths={
  bag:"M3 7h18l-2 14H5z M8 10V6a4 4 0 0 1 8 0v4",
  edit:"M4 16 16 4l4 4-12 12H4z M14 6l4 4",
  remove:"M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  check:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8 12l3 3 5-6",
  undo:"M4 10h10a5 5 0 0 1 0 10H9 M10 4l-6 6 6 6"
};
function Icon({name}:{name:keyof typeof paths}){
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round"><path d={paths[name]}/></svg>;
}
function Progress({list,compact}:{list:List;compact?:boolean}){
  return <>
    <progress aria-label="Куплено" max={list.itemCount||1} value={list.purchasedCount}/>
    <span className={styles.meta}>Осталось {list.itemCount-list.purchasedCount}{!compact && " · Куплено "+list.purchasedCount+" из "+list.itemCount}</span>
  </>;
}

function describe(row:Row|null) {
  if (!row) return "Удалено";
  if (!isItem(row)) return row.name;
  const {price,currency,purchaseDate,store}=row.details;
  return [row.name,quantity(row),price!=null && formatCurrencyAmount(String(price),String(currency)),
    purchaseDate,store,bought(row)?"Куплено":"В списке"].filter(Boolean).join(" · ");
}

export function Shopping({home=false,onBack}:{home?:boolean;onBack?:()=>void}){
  const sync=useShopping();
  const id=home||typeof window==="undefined"?null:new URLSearchParams(location.search).get("shopping");
  const [editor,open]=useState<Editor>();
  const [managing,manage]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,warn]=useState("");
  useUpdateBlocker(busy);
  const lock=useRef(false);
  const rows=sync?.rows;
  const products=rows?.filter(isItem) ?? [];
  const lists=rows?.filter(r=>!isItem(r)).map(r=>{
    const group=products.filter(p=>p.listId===r.id);
    return {...r,itemCount:group.length,purchasedCount:group.filter(bought).length};
  }).sort((a,b)=>a.name.localeCompare(b.name,"ru"));
  const list=lists?.find(l=>l.id===id);
  const items=products.filter(p=>p.listId===id);
  const failure=sync?.error;
  const conflict=sync?.conflict;

  async function save(change:Editor,form?:FormData){
    if(lock.current || !sync)return;
    lock.current=true;
    setBusy(true);
    warn("");
    const value=(key:string)=>String(form?.get(key)??"").trim();
    try{
      const item=change.item;
      if(change.kind==="list"){
        const before=change.list ?? null;
        await sync.save(change.remove ? {before,after:null,deleteItems:true}
          : {before,after:{id:before?.id ?? crypto.randomUUID(),name:value("name")}});
      }else if(change.remove){
        await sync.save({before:item!,after:null});
      }else{
        const done=item?(form?bought(item):!bought(item)):false;
        const changed=form&&value("quantity")!==quantity(item);
        await sync.save({before:item ?? null,after:{
          id:item?.id ?? crypto.randomUUID(),listId:list!.id,name:form?value("name"):item!.name,
          details:{currency:"RUB",...item?.details,purchased:done,...(changed?{quantity:value("quantity"),unit:""}:{}),
            ...(form?{price:value("price").replace(",","."),purchaseDate:value("purchaseDate"),store:value("store")}:{})}
        }});
      }
      if (form) open(undefined);
      if(id&&change.kind==="list"&&change.remove)location.replace(all);
    }catch(e){warn(e instanceof Error&&e.name==="Error"?e.message:"Не удалось сохранить. Проверьте сеть и свободное место на устройстве.");}
    finally{lock.current=false;setBusy(false);}
  }
  async function choose(replacement?:Change){
    if(!sync||!conflict||busy)return;
    setBusy(true);
    try{await sync.resolve(conflict.entry,replacement);warn("");}
    catch{warn("Не удалось применить выбор. Обновите покупки.");}
    finally{setBusy(false);}
  }
  function show(next?:Editor){warn("");open(next);}
  function action(name:keyof typeof paths,label:string,click:()=>void){
    return <button type="button" className={styles.icon} disabled={busy} title={label} aria-label={label} onClick={click}><Icon name={name}/></button>;
  }
  const error=failure&&<p role="alert">{failure} {sync.retry && <button onClick={sync.retry}>Повторить</button>}</p>;
  const status=sync && rows && <div className={styles.status} role="status" data-waiting={sync.offline || !!sync.pending}>
    {sync.volatile?"Доступно только с интернетом":conflict?"Нужно проверить изменения":
      sync.offline?"Нет сети · Сохранено на устройстве":sync.pending?"Синхронизация…":failure?"Сохранено на устройстве":"Синхронизировано"}
    {!!sync.pending && <span> · В очереди {sync.pending}</span>}
  </div>;
  const review=conflict&&<div className={styles.review} role="alert">
    <strong>{conflict.error}</strong>
    <p>На устройстве · {describe(conflict.entry.after)}</p>
    <p>На сервере · {describe(conflict.current)}</p>
    <button disabled={busy} onClick={()=>void choose()}>Оставить с сервера</button>
    {conflict.resolution==="choose" &&
      <button disabled={busy} onClick={()=>void choose({before:conflict.current,after:conflict.entry.after,deleteItems:conflict.entry.deleteItems})}>Применить моё</button>}
    {conflict.resolution==="missing-list" && !conflict.current && !!lists?.length &&
      <form className={styles.form} onSubmit={e=>{
        e.preventDefault();
        const row=conflict.entry.after;
        const listId=String(new FormData(e.currentTarget).get("listId"));
        if(row && isItem(row))void choose({before:null,after:{...row,listId}});
      }}>
        <label>Сохранить товар в другом списке
          <select name="listId" required defaultValue="">
            <option value="" disabled>Выберите список</option>
            {lists.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <button disabled={busy}>Сохранить товар</button>
      </form>}
    {conflict.resolution==="rename" &&
      <form className={styles.form} onSubmit={e=>{
        e.preventDefault();
        const name=String(new FormData(e.currentTarget).get("name") ?? "");
        void choose({before:conflict.current,after:{id:target(conflict.entry).id,name}});
      }}>
        <label>Другое название<input name="name" required maxLength={100}/></label>
        <button disabled={busy}>Переименовать</button>
      </form>}
  </div>;
  const cards=<div className={styles.grid}>{lists?.filter(list=>!home || list.itemCount>list.purchasedCount).slice(0,home?4:undefined).map(l=>
    <a className={styles.card} key={l.id} href={all+"&shopping="+l.id}>
      <span><Icon name="bag"/><strong>{l.name}</strong></span>
      <Progress list={l} compact={home}/>
    </a>)}</div>;
  if(home)return <section className={styles.home}><header><h2>Покупки</h2><a href={all}>Все списки →</a></header>{error}{(sync?.pending||sync?.offline)?status:null}{cards}</section>;

  const current=editor?.item;
  const fields=current?.details;
  const title=editor?.remove?(current?"Удалить товар?":"Удалить список?"):editor?.kind==="list"?(editor.rename?"Переименовать список":"Новый список"):current?"Изменить товар":"Добавить товар";
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(editor)void save(editor,new FormData(e.currentTarget));
  }
  if (!sync) return <p>Загружаем покупки…</p>;
  return <section className={styles.panel} data-shopping-panel="">
    {id?<a href={all}>← Все списки</a>:<div className="two-bar">
      {onBack?<button type="button" onClick={onBack} aria-label="← Вся коллекция">‹</button>:<span/>}
      <h1>Покупки</h1>
      <button type="button" aria-label="+ Новый список" onClick={()=>show({kind:"list"})}>＋</button>
    </div>}
    {status}{review}
    {error}
    {!editor&&message&&<p role="alert">{message}</p>}
    {!lists?(!failure&&"Загружаем…"):!id?<><button className={styles.manage} type="button" aria-expanded={managing} onClick={()=>manage(!managing)}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2"><path d="M4 6h.1M4 12h.1M4 18h.1M9 6h12M9 12h12M9 18h12"/></svg>
        Управление списками
      </button>
      {managing&&<div className={styles.management}>
        <button className={styles.primary} onClick={()=>show({kind:"list"})}>Создать список</button>
        {lists.map(l=><header key={l.id}><strong>{l.name}</strong>
          {action("edit","Переименовать список "+l.name,()=>show({kind:"list",rename:true,list:l}))}
          {action("remove","Удалить список "+l.name,()=>show({kind:"list",remove:true,list:l}))}
        </header>)}
      </div>}
      {cards}{!lists.length&&<p>Создайте первый список покупок.</p>}</>:!list?<p>Список недоступен</p>:<>
      <header><h1>{list.name}</h1>
        {action("edit","Переименовать список",()=>show({kind:"list",rename:true,list}))}
        {action("remove","Удалить список",()=>show({kind:"list",remove:true,list}))}
      </header>
      <Progress list={list}/>
      <header><button className={styles.primary} disabled={busy} onClick={()=>show({kind:"item"})}>+ Добавить товар</button>{!sync?.offline && !sync?.pending && <ShareButton type="shopping" id={list.id}/>}</header>
      {!items.length&&<p>В этом списке пока нет товаров.</p>}
      {[false,true].map(done=>{
        const group=items.filter(i=>bought(i)===done);
        return group.length>0&&<div key={String(done)}>
          {done&&<h2>Куплено</h2>}
          {group.map(item=>{
            const d=item.details;
            const extra=[d.price!=null&&formatCurrencyAmount(String(d.price),String(d.currency||"RUB")),d.purchaseDate&&String(d.purchaseDate).split("-").reverse().join("."),d.store].filter(Boolean).join(" · ");
            return <article className={styles.row} key={item.id}>
              <button type="button" className={styles.icon} disabled={busy}
                title={done?"Вернуть в активные":"Куплено"} aria-label={done?"Вернуть в активные":"Куплено"}
                onClick={()=>void save({kind:"item",item})}><Icon name={done?"undo":"check"}/></button>
              <div><div className={done?styles.done:undefined}>{item.name} <span>{quantity(item)}</span></div>{extra&&<small>{extra}</small>}</div>
              <details className={styles.actions}>
                <summary aria-label={"Действия с товаром "+item.name}>•••</summary>
                <div>
              {action("edit","Изменить товар",()=>show({kind:"item",item}))}
              {action("remove","Удалить товар",()=>show({kind:"item",item,remove:true}))}
                </div>
              </details>
            </article>;
          })}
        </div>;
      })}
    </>}
    {editor&&(!id||list)&&<AppDialog title={title} onClose={()=>show()} closeDisabled={busy}>
      <form className={styles.form} onSubmit={submit}>
        {editor.remove?<p>{current?.name || `«${list?.name}» и все товары, включая купленные, удалятся у обоих участников.`}</p>:<>
          <label>Название<input name="name" required maxLength={editor.kind==="list"?100:160} defaultValue={editor.rename?list?.name:current?.name}/></label>
          {editor.kind==="item"&&<>
            <label>Количество<input name="quantity" maxLength={Math.max(40,quantity(current).length)} placeholder="Например, 2 кг" defaultValue={quantity(current)}/></label>
            <details><summary>Дополнительные параметры</summary>
              <label>Цена ({String(fields?.currency||"RUB")})<input name="price" inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" defaultValue={String(fields?.price??"")}/></label>
              <label>Дата покупки<input name="purchaseDate" type="date" defaultValue={String(fields?.purchaseDate??"")}/></label>
              <label>Магазин<input name="store" maxLength={120} defaultValue={String(fields?.store??"")}/></label>
            </details>
          </>}
        </>}
        {message&&<p role="alert">{message}</p>}
        <button className={styles.primary} disabled={busy}>{busy?"Сохраняем…":editor.remove?"Удалить":"Сохранить"}</button>
      </form>
    </AppDialog>}
  </section>;
}
