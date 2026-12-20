"use client";

import {useEffect, useRef, useState, type FormEvent} from "react";
import {productLink, type PriceDetails} from "@/lib/ozon-price.mjs";
import AppDialog from "@/components/app-dialog";
import {ShareButton} from "./smart-cards";
import {formatCurrencyAmount} from "@/lib/finance-core.mjs";
import styles from "./shopping.module.css";

type List = {id:string; name:string; itemCount:number; purchasedCount:number};
type Item = {id:string; title:string; completedAt:string|null; updatedAt:string; details:PriceDetails & {price?:number;store?:string;purchaseDate?:string;currency?:string;quantity?:string;unit?:string}};
type Editor = {kind:"list"|"item"; item?:Item; remove?:boolean; rename?:boolean};
const listsUrl="/api/couples/shopping-lists";
const entriesUrl="/api/couples/entries";
const all="/space?tab=collection&module=shopping";
const bought=(item:Item)=>Boolean(item.completedAt||item.details.purchased);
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
function PriceFields({fields,done}:{fields?:PriceDetails;done:boolean}){
  const [url,setUrl]=useState(fields?.ozonUrl??"");
  const [watch,setWatch]=useState(fields?.watchPrice??true);
  const [mode,setMode]=useState(fields?.priceAlert??"both");
  return <details className={styles.watch} open={Boolean(fields?.ozonUrl)}>
    <summary>Ссылка и цена Ozon</summary>
    <label>Ссылка на товар<input name="ozonUrl" type="url" inputMode="url" maxLength={2048} value={url}
      placeholder="https://www.ozon.ru/product/…" onChange={e=>setUrl(e.target.value)}/></label>
    {url.trim()&&!done&&<>
      <label>Цена на Ozon сейчас, ₽<input name="observedPrice" inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" placeholder="Можно указать вручную"/></label>
      <label className={styles.toggle}><input type="checkbox" name="watchPrice" checked={watch} onChange={e=>setWatch(e.target.checked)}/>Проверять раз в сутки</label>
      {watch&&<>
        <label>Уведомления в TWO<select name="priceAlert" value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="both">Любое изменение</option><option value="down">Снижение</option>
          <option value="up">Повышение</option><option value="target">Только при достижении цели</option>
          <option value="none">Не уведомлять</option>
        </select></label>
        <label>Желаемая цена, ₽<input name="targetPrice" required={mode==="target"} inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" defaultValue={String(fields?.targetPrice??"")} placeholder={mode==="target"?"Введите сумму":"Необязательно"}/></label>
        <small>Проверяем публичную цену товара. Она может отличаться от цены в вашем аккаунте. Если Ozon скроет цену, её можно записать вручную. История общая для пары.</small>
      </>}
    </>}
  </details>;
}
const cost=(cents:number)=>formatCurrencyAmount(String(cents/100),"RUB");
function PriceInfo({details:d,done}:{details:PriceDetails;done:boolean}){
  const url=productLink(d.ozonUrl);
  if(!url)return null;
  const history=d.priceHistory??[];
  const last=history.at(-1), before=history.at(-2);
  const delta=last&&before?last.cents-before.cents:0;
  return <div className={styles.quote}>
    <a target="_blank" rel="noopener noreferrer" href={url}>Открыть на Ozon ↗</a>
    {last&&<strong>{cost(last.cents)} {delta!==0&&<span>{delta<0?"↓":"↑"} {cost(Math.abs(delta))}</span>}</strong>}
    {!done&&d.watchPrice&&<>
      {d.targetPrice&&<small>Цель · {cost(Math.round(d.targetPrice*100))}</small>}
      <small>{!d.checkedAt?"Ожидаем первую проверку":(d.priceStatus==="ok"?"Проверено":"Цена недоступна")+" · "+new Date(d.checkedAt).toLocaleDateString("ru-RU")}</small>
    </>}
    {!!history.length&&<details><summary>История цен</summary>
      {history.slice().reverse().map(point=><small key={point.at}>{new Date(point.at).toLocaleDateString("ru-RU")} · {cost(point.cents)}{point.source==="manual"?" · вручную":" · Ozon"}</small>)}
    </details>}
  </div>;
}
function Progress({list,compact}:{list:List;compact?:boolean}){
  return <>
    <span className={styles.meta}>Осталось {list.itemCount-list.purchasedCount}{!compact && " · Куплено "+list.purchasedCount}</span>
    <progress aria-label="Куплено" max={list.itemCount||1} value={list.purchasedCount}/>
  </>;
}

async function request(url:string,method="GET",body?:object,signal?:AbortSignal){
  const res=await fetch(url,{method,signal,cache:"no-store",...(body?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error||"Не удалось обновить покупки");
  return data;
}

export function Shopping({home=false,onBack}:{home?:boolean;onBack?:()=>void}){
  const id=home||typeof window==="undefined"?null:new URLSearchParams(location.search).get("shopping");
  const [lists,setLists]=useState<List[]>();
  const [items,setItems]=useState<Item[]>([]);
  const [editor,open]=useState<Editor>();
  const [busy,setBusy]=useState(false);
  const [message,warn]=useState("");
  const [failure,fail]=useState("");
  const [version,refresh]=useState(0);
  const lock=useRef(false);
  const list=lists?.find(l=>l.id===id);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    let loading=false;
    async function read(){
      if(loading||lock.current||document.hidden)return;
      loading=true;
      try{
        const result:List[]=(await request(listsUrl,"GET",undefined,signal)).lists;
        const selected=result.find(l=>l.id===id);
        const entries:Item[]=[];
        if(selected){
          for(let offset=0;offset<=selected.itemCount;offset+=200){
            const page=await request(entriesUrl+"?kind=collection&category=shopping&shoppingListId="+selected.id+"&offset="+offset,"GET",undefined,signal);
            entries.push(...page.entries);
            if(page.entries.length<200)break;
          }
        }
        if(!signal.aborted&&!lock.current){
          setItems([...new Map(entries.map(i=>[i.id,i])).values()]);
          setLists(result);
          fail("");
        }
      }catch{if(!signal.aborted)fail("Не удалось обновить покупки");}
      finally{loading=false;}
    }
    void read();
    const timer=setInterval(read,home?30000:15000);
    window.addEventListener("focus",read);
    document.addEventListener("visibilitychange",read);
    return ()=>{controller.abort();clearInterval(timer);window.removeEventListener("focus",read);document.removeEventListener("visibilitychange",read);};
  },[id,home,version]);

  async function save(change:Editor,form?:FormData){
    if(lock.current)return;
    lock.current=true;
    setBusy(true);
    warn("");
    const value=(key:string)=>String(form?.get(key)??"").trim();
    try{
      const item=change.item;
      if(change.kind==="list"){
        if(change.remove)await request(listsUrl+"?id="+list!.id,"DELETE");
        else await request(listsUrl,change.rename?"PATCH":"POST",{id:change.rename?list!.id:undefined,name:value("name")});
      }else if(change.remove){
        await request(entriesUrl+"?kind=collection&id="+item!.id,"DELETE");
      }else{
        const done=item?(form?bought(item):!bought(item)):false;
        const details={currency:"RUB",...item?.details,shoppingListId:list!.id,listName:list!.name,purchased:done};
        delete details.priceHistory;
        delete details.checkedAt;
        delete details.priceStatus;
        if(form){
          details.ozonUrl=value("ozonUrl");
          details.watchPrice=Boolean(details.ozonUrl)&&!done&&form.has("watchPrice");
          if(details.ozonUrl&&!productLink(details.ozonUrl))throw new Error("Вставьте полную или короткую ссылку на товар Ozon.");
          if(form.has("priceAlert"))details.priceAlert=value("priceAlert");
          if(form.has("targetPrice"))details.targetPrice=value("targetPrice")?Number(value("targetPrice").replace(",",".")):undefined;
        }
        const changed=form&&value("quantity")!==quantity(item);
        await request(entriesUrl,item?"PATCH":"POST",{
          ...item,observedPrice:form&&details.ozonUrl?value("observedPrice"):undefined,kind:"collection",collectionCategory:"shopping",title:form?value("name"):item?.title,completed:done,
          details:{...details,...(changed?{quantity:value("quantity"),unit:""}:{}),
            ...(form?{price:value("price").replace(",","."),purchaseDate:value("purchaseDate"),store:value("store")}:{})}
        });
      }
      open(undefined);
      if(change.kind==="list"&&change.remove){location.replace(all);return;}
      refresh(v=>v+1);
    }catch(e){warn(e instanceof Error&&!(e instanceof TypeError||e instanceof SyntaxError)?e.message:"Не удалось сохранить. Проверьте подключение и повторите.");}
    finally{lock.current=false;setBusy(false);}
  }
  function show(next?:Editor){warn("");open(next);}
  function action(name:keyof typeof paths,label:string,click:()=>void){
    return <button type="button" className={styles.icon} disabled={busy} title={label} aria-label={label} onClick={click}><Icon name={name}/></button>;
  }
  const error=failure&&<p role="alert">{failure} <button onClick={()=>refresh(v=>v+1)}>Повторить</button></p>;
  const cards=<div className={styles.grid}>{lists?.filter(list=>!home || list.itemCount>list.purchasedCount).slice(0,home?4:undefined).map(l=>
    <a className={styles.card} key={l.id} href={all+"&shopping="+l.id}>
      <span><Icon name="bag"/><strong>{l.name}</strong></span>
      <Progress list={l} compact={home}/>
    </a>)}</div>;
  if(home)return <section className={styles.home}><header><h2>Покупки</h2><a href={all}>Все списки →</a></header>{error}{cards}</section>;

  const current=editor?.item;
  const fields=current?.details;
  const title=editor?.remove?(current?"Удалить товар?":"Удалить список?"):editor?.kind==="list"?(editor.rename?"Переименовать список":"Новый список"):current?"Изменить товар":"Добавить товар";
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(editor)void save(editor,new FormData(e.currentTarget));
  }
  return <section className={styles.panel}>
    {id?<a href={all}>← Все списки</a>:<button onClick={onBack}>← Вся коллекция</button>}
    {error}
    {!editor&&message&&<p role="alert">{message}</p>}
    {!lists?(!failure&&"Загружаем…"):!id?<><header><h1>Покупки</h1><button className={styles.primary} onClick={()=>show({kind:"list"})}>+ Новый список</button></header>
      {cards}{!lists.length&&<p>Создайте первый список покупок.</p>}</>:!list?<p>Список недоступен</p>:<>
      <header><h1>{list.name}</h1>
        {action("edit","Переименовать список",()=>show({kind:"list",rename:true}))}
        {action("remove","Удалить список",()=>show({kind:"list",remove:true}))}
      </header>
      <Progress list={list}/>
      <header><button className={styles.primary} onClick={()=>show({kind:"item"})}>+ Добавить товар</button><ShareButton type="shopping" id={list.id}/></header>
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
              <div><div className={done?styles.done:undefined}>{item.title} <span>{quantity(item)}</span></div>{extra&&<small>{extra}</small>}<PriceInfo details={d} done={done}/></div>
              <details className={styles.actions}>
                <summary aria-label={"Действия с товаром "+item.title}>•••</summary>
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
        {editor.remove?<p>{current?.title||list?.name}</p>:<>
          <label>Название<input name="name" required maxLength={editor.kind==="list"?100:160} defaultValue={editor.rename?list?.name:current?.title}/></label>
          {editor.kind==="item"&&<>
            <label>Количество<input name="quantity" maxLength={Math.max(40,quantity(current).length)} placeholder="Например, 2 кг" defaultValue={quantity(current)}/></label>
            <PriceFields fields={fields} done={!!current&&bought(current)}/>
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
