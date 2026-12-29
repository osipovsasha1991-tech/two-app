import {photos,type Operation} from "@/lib/offline-contract";
import {uploadPresignedImage} from "@/lib/image-upload-client.mjs";
import {readFileBlob,requireSelected} from "./shopping-storage";

export type TransferProgress={name:string;percent?:number};

export async function transfer(selector:string,op:Operation,headers:Record<string,string>,
  progress:(value?:TransferProgress)=>void,signal:AbortSignal) {
  const descriptor=op.upload!;
  const blob=await readFileBlob(selector,descriptor);
  if(!blob) return {status:422,ok:false,body:{error:"Файл больше не доступен на устройстве."}};
  const file=new File([blob],descriptor.name,{type:descriptor.type});
  const send=async(path:string,data:FormData|Record<string,unknown>)=>{
    requireSelected(selector);
    const form=data instanceof FormData;
    const scoped:Record<string,string>={...headers,"X-Two-Operation":op.key};
    if(form) delete scoped["Content-Type"];
    const reply=await fetch(path,{method:"POST",cache:"no-store",headers:scoped,
      body:form?data:JSON.stringify(data),signal:AbortSignal.any([signal,AbortSignal.timeout(120000)])});
    if(reply.status>=500||reply.status===408||reply.status===429) throw Error("retry");
    return {body:await reply.json(),status:reply.status,ok:reply.ok};
  };
  progress({name:file.name});
  try {
    if(op.path!==photos) {
      const booking=new URL(op.path,location.origin).searchParams.get("bookingId");
      const data=new FormData();
      data.append("file",file,file.name);
      return await send("/api/couples/trips/bookings/"+booking+"/attachments",data);
    }
    const {caption,takenAt,...context}=op.body;
    const start=await send(photos,{...context,action:"upload",id:op.id,contentType:file.type});
    if(start.status===410) throw Error("renew upload");
    if(!start.ok||start.body.alreadyCompleted) return start;
    requireSelected(selector);
    signal.throwIfAborted();
    // Signed fields live only for this attempt. A retry asks for fresh ones.
    await uploadPresignedImage(start.body.url,start.body.fields,file,{
      onXhr:xhr=>{
        const cancel=()=>xhr.abort();
        signal.addEventListener("abort",cancel,{once:true});
        xhr.addEventListener("loadend",()=>signal.removeEventListener("abort",cancel),{once:true});
      },
      onProgress:percent=>progress({name:file.name,percent})
    });
    const done=await send(photos,{action:"complete",id:op.id,caption,takenAt});
    if(done.status===410||done.status===404) throw Error("renew upload");
    return done;
  } finally { progress(); }
}
