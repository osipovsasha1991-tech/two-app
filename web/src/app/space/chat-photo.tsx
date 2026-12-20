"use client";
import {createContext,useContext,useEffect,useRef,useState,type ComponentProps} from "react";

// One in-memory cache per signed-in Messenger. No private URLs in the service worker.
export class ChatPhotos {
  private entries=new Map<string,Blob>();
  private bytes=0;
  private generation=0;
  clear(){this.entries.clear();this.bytes=0;this.generation++;}
  async get(path:string,signal:AbortSignal){
    const hit=this.entries.get(path);
    if(hit){this.entries.delete(path);this.entries.set(path,hit);return hit;}
    const generation=this.generation;
    const response=await fetch(path,{signal,cache:"no-store"});
    if(!response.ok)throw Error("photo");
    const file=await response.blob();
    if(signal.aborted||generation!==this.generation)throw Error("expired");
    if(file.type.startsWith("image/")&&!this.entries.has(path)&&file.size<=32_000_000){
      this.entries.set(path,file);
      this.bytes+=file.size;
      for(const [key,old] of this.entries){
        if(this.bytes<=64_000_000)break;
        this.entries.delete(key);this.bytes-=old.size;
      }
    }
    return file;
  }
}
export const PhotoContext=createContext<ChatPhotos|null>(null);
export function ChatPhoto({src,alt,...props}:ComponentProps<"img">&{src:string;alt:string}){
  const cache=useContext(PhotoContext);
  const el=useRef<HTMLImageElement>(null);
  const [loaded,setLoaded]=useState<{path:string;url:string}>();
  useEffect(()=>{
    const node=el.current;
    if(!cache||!node)return;
    const controller=new AbortController();
    let url="";
    let observer:IntersectionObserver|undefined;
    function load(){
      if(!cache)return;
      observer?.disconnect();
      cache.get(src,controller.signal).then(file=>{
        if(controller.signal.aborted)return;
        url=URL.createObjectURL(file);
        setLoaded({path:src,url});
      }).catch(()=>{if(!controller.signal.aborted)setLoaded({path:src,url:src});});
    }
    const root=node.closest("dialog,[role=dialog]") ? null : node.closest(".chat-history");
    if(!root)load();
    else {
      observer=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting))load();
      },{root,rootMargin:"480px 0px"});
      observer.observe(node);
    }
    return ()=>{observer?.disconnect();controller.abort();if(url)URL.revokeObjectURL(url);};
  },[cache,src]);
  const source=!cache?src:loaded?.path===src?loaded.url:undefined;
  // Reserve the thumbnail's dimensions while the authenticated request is in flight.
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} alt={alt} ref={el} src={source} style={source?props.style:{...props.style,visibility:"hidden"}}/>;
}
