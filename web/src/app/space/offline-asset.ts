"use client";

import {useEffect,useState} from "react";
import {useOfflineClient,useOfflineState} from "./offline-provider";

// Blob URLs belong to the mounted viewer. The durable copy stays encrypted.
export function useOfflineAsset(path?:string) {
  const client=useOfflineClient();
  const state=useOfflineState();
  const enabled=state?.filesEnabled;
  const scope=state?.scope;
  const disconnected=state?.disconnected;
  const id=path?.split("?")[0].split("/").at(-1);
  const pending=!!id&&state?.uploads.includes(id);
  const [attempt,setAttempt]=useState(0);
  const identity=JSON.stringify([attempt,scope,path,disconnected,pending,state?.mediaRevision]);
  const [asset,setAsset]=useState<{identity:string;url?:string}>();
  useEffect(()=>{
    if(!path||!client||!enabled||!scope) return;
    let live=true,url:string|undefined;
    void client.asset(path).catch(()=>undefined).then(blob=>{
      if(!live) return;
      if(blob) url=URL.createObjectURL(blob);
      setAsset({identity,url});
    });
    return ()=>{
      live=false;
      if(url) URL.revokeObjectURL(url);
    };
  },[client,enabled,scope,path,identity]);
  const saved=asset?.identity===identity?asset:undefined;
  const legacy=!client||enabled===false&&!state?.locked;
  const url=legacy?path:saved?.url;
  return {url,pending,retry:disconnected?undefined:()=>setAttempt(n=>n+1),loading:!!path&&!legacy&&!saved,download:url?.startsWith("blob:")?url:url&&url+"?download=1"};
}
