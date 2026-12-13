"use client";
import {useEffect,useRef,useState} from "react";
import AppDialog from "@/components/app-dialog";
import {chatApi} from "@/lib/messaging/transport";

export type Media={id:string;name:string;mime:string;size:number;kind:"photo"|"voice"|"video"|"document";duration?:number};
export type Upload={file:File;url:string;key:string;id?:string;progress:number;state:string};
const duration=(s:number)=>Math.floor(s/60)+":"+String(Math.floor(s%60)).padStart(2,"0");
export const types={photo:"Фото",video:"Видео",voice:"Голосовое сообщение",document:"Документ"};
const url=(chat:string,f:Media)=>"/api/messaging/conversations/"+chat+"/files/"+f.id;
function Player({file,src}:{file:Media;src:string}){
  const video=useRef<HTMLVideoElement>(null);
  const audio=useRef<HTMLAudioElement>(null);
  const [failed,fail]=useState(false);
  useEffect(()=>{
    const node=video.current;
    if(!node)return;
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){
        node.preload="metadata";
        node.src=src+"#t=0.01";
        observer.disconnect();
      }
    });
    observer.observe(node);
    return ()=>observer.disconnect();
  },[src]);
  if(failed)return <span>Формат недоступен. Скачайте файл.</span>;
  if(file.kind==="video")return <video ref={video} controls playsInline preload="none" aria-label="Видео" onError={()=>fail(true)}/>;
  return <div><audio ref={audio} controls preload="none" aria-label="Голосовое сообщение" src={src} onError={()=>fail(true)}
    onPlay={e=>document.querySelectorAll("audio").forEach(a=>{if(a!==e.currentTarget)a.pause();})}/>
    {[1,1.5,2].map(speed=><button type="button" key={speed} onClick={()=>{if(audio.current)audio.current.playbackRate=speed;}}>{speed}×</button>)}</div>;
}
export function Gallery({files,chat}:{files:Media[];chat:string}){
  const [index,show]=useState(-1);
  const [zoom,setZoom]=useState(false);
  const [error,setError]=useState(false);
  const photos=files.filter(f=>f.kind==="photo"),current=photos[index];
  async function share(){
    try{
      const response=await fetch(url(chat,current),{cache:"no-store"});
      if(!response.ok)throw Error();
      const file=new File([await response.blob()],current.name,{type:current.mime});
      await navigator.share({files:[file]});
    }catch(e){if((e as Error).name!=="AbortError")setError(true);}
  }
  return <div className="chat-files">
    {files.map(file=><div key={file.id} className={file.kind}>
      {file.kind==="photo"?<button type="button" aria-label="Открыть фотографию" onClick={()=>{show(photos.indexOf(file));setZoom(false);setError(false);}}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img alt="Фото" loading="lazy" src={url(chat,file)+"?thumb"}/></button>:<>
        {file.kind==="document"?<strong>▤ {file.name} · {Math.ceil(file.size/1024)} КБ</strong>:<>
          <Player file={file} src={url(chat,file)}/><span>{duration(file.duration??0)}</span></>}
        <a download href={url(chat,file)+"?download"}>Скачать</a></>}
    </div>)}
    {current&&<AppDialog fullScreen title="Фотография" onClose={()=>show(-1)}>
      <div className="overflow-auto max-h-[65dvh]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url(chat,current)} alt="Фотография" onDoubleClick={()=>setZoom(!zoom)} style={{width:zoom?"200%":"100%",maxWidth:"none"}}/>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {photos.length>1&&<><button disabled={!index} onClick={()=>show(index-1)}>Предыдущая</button><button disabled={index>=photos.length-1} onClick={()=>show(index+1)}>Следующая</button></>}
        <button onClick={()=>setZoom(!zoom)}>{zoom?"Уменьшить":"Увеличить"}</button>
        <a download href={url(chat,current)+"?download"}>Скачать</a>
        {typeof navigator.share==="function"&&<button onClick={share}>Поделиться</button>}
        {error&&<p>Не удалось поделиться файлом.</p>}
      </div>
    </AppDialog>}
  </div>;
}

function Preview({item}:{item:Upload}){
  const {file,url}=item;
  // eslint-disable-next-line @next/next/no-img-element
  if(file.type.startsWith("image/"))return <img width={48} height={48} alt="Фото" src={url}/>;
  if(file.type.startsWith("video/"))return <video width={80} preload="metadata" playsInline controls src={url}/>;
  if(file.type.startsWith("audio/"))return <audio controls src={url} onPlay={e=>document.querySelectorAll("audio").forEach(a=>{if(a!==e.currentTarget)a.pause();})}/>;
  return <span>{file.name}</span>;
}
type Props={route:string;account:string;change:(files:Upload[],cid:string)=>void};
export function Attach({route,account,change}:Props){
  const list=useRef<Upload[]>([]);
  const cid=useRef("");
  const input=useRef<HTMLInputElement>(null);
  const [items,set]=useState<Upload[]>([]);
  const [error,warn]=useState("");
  const [recording,record]=useState(false);
  const recorder=useRef<MediaRecorder|null>(null);
  const [elapsed,time]=useState(0);
  const pending=useRef<XMLHttpRequest|null>(null);
  const running=useRef(false);
  const mounted=useRef(true);
  useEffect(()=>{
    mounted.current=true;
    const files=list.current;
    return ()=>{
      mounted.current=false;
      pending.current?.abort();
      recorder.current?.stream.getTracks().forEach(t=>t.stop());
      files.forEach(item=>URL.revokeObjectURL(item.url));
    };
  },[]);
  useEffect(()=>{
    if(!recording)return;
    const timer=setInterval(()=>time(t=>t+1),1000);
    return ()=>clearInterval(timer);
  },[recording]);
  function refresh(){
    if(!mounted.current)return;
    set([...list.current]);change([...list.current],cid.current);
  }
  async function pump(){
    if(running.current)return;
    running.current=true;
    while(mounted.current){
      const item=list.current.find(f=>f.state==="Выбрано");
      if(!item)break;
      try{
        item.state="Проверка";refresh();
        const file=item.file;
        const {id}=await chatApi<{id:string}>(account,route+"/uploads",{clientMessageId:cid.current,name:file.name,mime:file.type.split(";")[0],size:file.size});
        item.id=id;
        if(!mounted.current||!list.current.includes(item)){cancel(id);continue;}
        await new Promise<void>((ok,bad)=>{
          const xhr=pending.current=new XMLHttpRequest();
          xhr.open("PUT","/api/messaging/"+route+"/files/"+id);
          xhr.timeout=90000;
          xhr.setRequestHeader("X-Two-Account",account);
          xhr.upload.onprogress=e=>{
            item.progress=Math.round(e.loaded*100/file.size);
            item.state=item.progress===100?"Обработка":"Загрузка";refresh();
          };
          xhr.onload=()=>xhr.status===200?ok():bad();
          xhr.onerror=xhr.ontimeout=xhr.onabort=()=>bad();
          xhr.send(file);
        });
        item.state="Готово";
      }catch{
        if(item.id)cancel(item.id);
        item.state="Ошибка";
      }finally{pending.current=null;refresh();}
    }
    running.current=false;
  }
  function cancel(id:string){void chatApi(account,route+"/cancel",{id}).catch(()=>{});}
  function add(files:File[]){
    if(list.current.length+files.length>10||files.some(f=>!f.size||f.size>8388608)||[...list.current.map(i=>i.file),...files].reduce((n,f)=>n+f.size,0)>33554432){
      warn("До 10 файлов, 8 МБ каждый и 32 МБ суммарно.");return;
    }
    warn("");
    if(!list.current.length)cid.current=crypto.randomUUID();
    for(const file of files)list.current.push({file,url:URL.createObjectURL(file),key:crypto.randomUUID(),progress:0,state:"Выбрано"});
    refresh();void pump();
  }
  function remove(item:Upload){
    if(["Загрузка","Обработка","Проверка"].includes(item.state)&&item.id)pending.current?.abort();
    if(item.id)cancel(item.id);
    URL.revokeObjectURL(item.url);
    list.current.splice(list.current.indexOf(item),1);refresh();
  }
  async function start(){
    warn("");
    let stream:MediaStream|undefined;
    try{
      const mime=["audio/mp4;codecs=mp4a.40.2","audio/webm;codecs=opus","audio/mp4"].find(t=>MediaRecorder.isTypeSupported(t));
      if(!mime||!navigator.mediaDevices)throw Error();
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(!mounted.current||recorder.current) {stream.getTracks().forEach(t=>t.stop());return;}
      const rec=recorder.current=new MediaRecorder(stream,{mimeType:mime,audioBitsPerSecond:64000});
      const chunks:Blob[]=[];
      let bytes=0;
      const stop=()=>{if(rec.state==="recording")rec.stop();};
      const abort=()=>{recorder.current=null;warn("Запись прервана.");stop();};
      rec.ondataavailable=e=>{chunks.push(e.data);bytes+=e.data.size;if(bytes>8388608)abort();};
      rec.onerror=abort;
      stream.getAudioTracks()[0].onended=abort;
      const timer=setTimeout(stop,599000);
      rec.onstop=()=>{
        clearTimeout(timer);
        rec.stream.getTracks().forEach(t=>t.stop());
        if(!mounted.current)return;
        record(false);
        if(recorder.current===rec&&bytes)add([new File(chunks,mime.includes("mp4")?"voice.m4a":"voice.weba",{type:mime.split(";")[0]})]);
        recorder.current=null;
      };
      rec.start(500);record(true);time(0);
    }catch{stream?.getTracks().forEach(t=>t.stop());recorder.current=null;warn("Запись недоступна. Проверьте микрофон и разрешение браузера.");}
  }
  return <>
    <input hidden ref={input} type="file" multiple accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.mp4,.mov,.webm,.pdf,.txt,.docx,.xlsx,.pptx"
      onChange={e=>{add(Array.from(e.target.files??[]));e.target.value="";}}/>
    {!recording&&<button type="button" aria-label="Вложения" onClick={()=>input.current?.click()}>＋</button>}
    {recording?<div className="voice-record"><span>● {duration(elapsed)}</span><button type="button" onClick={()=>recorder.current?.stop()}>Стоп</button>
      <button type="button" onClick={()=>{const rec=recorder.current;recorder.current=null;rec?.stop();}}>Отмена</button></div>:
      !items.length&&<button type="button" className="mic" aria-label="Записать голосовое" onClick={start}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>
      </button>}
    {(error||!!items.length)&&<div className="chat-previews">
      {error&&<p role="alert">{error}</p>}
      {items.map(item=><div key={item.key}><Preview item={item}/><span>{item.state} {item.progress}%</span>
        {item.state==="Ошибка"&&<button type="button" onClick={()=>{item.id=undefined;item.state="Выбрано";void pump();}}>Повторить</button>}
        <button type="button" aria-label="Убрать файл" onClick={()=>remove(item)}>×</button></div>)}
    </div>}
  </>;
}
