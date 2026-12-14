import {hkdfSync,createCipheriv,createDecipheriv,randomBytes} from "node:crypto";
import {Input,BufferSource,MP4,QTFF,WEBM} from "mediabunny";
import yauzl from "yauzl";
import sharp from "sharp";
import {normalizeImageBuffer} from "../image-validation.mjs";
import {detectTripAttachmentType} from "../trip-attachment-core.mjs";

export const cap=8*1024*1024;
export const segment=256*1024;
export function codec(dek,file){
  const aad=Buffer.from(["two","attachment",1,file.conversation_id,file.sender_id,file.client_id,file.id].join(":"));
  const key=Buffer.from(hkdfSync("sha256",dek,file.id,aad,32));
  function seal(data,label){
    const nonce=randomBytes(12);
    const c=createCipheriv("aes-256-gcm",key,nonce);
    c.setAAD(Buffer.concat([aad,Buffer.from(":"+label)]));
    return Buffer.concat([nonce,c.update(data),c.final(),c.getAuthTag()]);
  }
  function open(data,label){
    const c=createDecipheriv("aes-256-gcm",key,data.subarray(0,12));
    c.setAAD(Buffer.concat([aad,Buffer.from(":"+label)]));
    c.setAuthTag(data.subarray(-16));
    return Buffer.concat([c.update(data.subarray(12,-16)),c.final()]);
  }
  function pack(body){
    const parts=[];
    for(let i=0;i<body.length;i+=segment) parts.push(seal(body.subarray(i,i+segment),"part:"+body.length+":"+i));
    return Buffer.concat(parts);
  }
  function unpack(body,length,start=0,end=length-1){
    if(length<1||length>cap||body.length!==length+28*Math.ceil(length/segment)||start<0||end>=length||end<start)throw Error();
    const parts=[];
    const first=Math.floor(start/segment);
    for(let i=first;i<=Math.floor(end/segment);i++){
      parts.push(open(body.subarray(i*(segment+28),(i+1)*(segment+28)),"part:"+length+":"+i*segment));
    }
    return Buffer.concat(parts).subarray(start-first*segment,end+1-first*segment);
  }
  return {seal,open,pack,unpack};
}
const office={docx:["word/document.xml","wordprocessingml.document"],xlsx:["xl/workbook.xml","spreadsheetml.sheet"],pptx:["ppt/presentation.xml","presentationml.presentation"]};
const types={jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",heic:"image/heic",heif:"image/heif",
  pdf:"application/pdf",txt:"text/plain",mp4:"video/mp4",mov:"video/quicktime",webm:"video/webm",m4a:"audio/mp4",weba:"audio/webm"};
export function describe(name,mime,size){
  if(typeof name!=="string"||!name||name.length>160||/[\p{C}/\\<>":|?*]/u.test(name)||!name.includes(".")||!Number.isInteger(size)||size<=0||size>cap)throw Error();
  const ext=name.split(".").pop().toLowerCase();
  const type=Object.hasOwn(office,ext)?"application/vnd.openxmlformats-officedocument."+office[ext][1]:Object.hasOwn(types,ext)?types[ext]:null;
  if(!type || (mime && mime!==type && !(mime==="image/jpg"&&type==="image/jpeg")))throw Error();
  return {name,mime:type,ext};
}
function check(value){if(!value)throw Error("Invalid media");}
function checkOffice(data,ext){
  return new Promise((resolve,reject)=>{
    yauzl.fromBuffer(data,{lazyEntries:true,strictFileNames:true},(error,zip)=>{
      if(error)return reject(error);
      let total=0,manifest=false,main=false;
      const seen=new Set();
      const fail=()=>{zip.close();reject(Error());};
      zip.on("error",fail);
      zip.on("end",()=>manifest&&main?resolve(true):reject(Error()));
      zip.on("entry",entry=>{
        const name=entry.fileName;
        total+=entry.uncompressedSize;
        if(seen.has(name)||seen.size>=512||total>24*1024*1024||entry.isEncrypted()||entry.uncompressedSize>cap||
           /(\.\.|vba|activex|embedding|externalLink)/i.test(name)||!/\.(xml|rels|jpg|jpeg|png)$|\/$/i.test(name))return fail();
        seen.add(name);
        zip.openReadStream(entry,(err,stream)=>{
          if(err)return fail();
          const chunks=[];
          stream.on("data",chunk=>chunks.push(chunk));
          stream.on("error",fail);
          stream.on("end",()=>{
            const bytes=Buffer.concat(chunks);
            if(/\.(png|jpe?g)$/i.test(name)){
              if(!detectTripAttachmentType(bytes,/\.png$/i.test(name)?"image/png":"image/jpeg"))return fail();
              zip.readEntry();return;
            }
            if(name.endsWith("/")&&bytes.length===0){zip.readEntry();return;}
            let content;
            try{content=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{return fail();}
            if(!/^\s*</u.test(content)||content.includes("\0"))return fail();
            if(/macroEnabled|<!ENTITY|<!DOCTYPE|TargetMode\s*=\s*['"]External|javascript:|<script|<html|vbaProject/i.test(content))return fail();
            if(name==="[Content_Types].xml")manifest=content.includes(office[ext][1]+".main+xml");
            if(name===office[ext][0])main=({docx:/<(?:\w+:)?document\b/,xlsx:/<(?:\w+:)?workbook\b/,pptx:/<(?:\w+:)?presentation\b/})[ext].test(content);
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}
export async function inspect(data,meta){
  check(data.length>0&&data.length<=cap);
  const {mime,ext}=meta;
  if(mime.startsWith("image/")){
    check(detectTripAttachmentType(data,mime));
    const normalized=await normalizeImageBuffer(data,mime);
    check(normalized && normalized.body.length<=cap);
    const thumb=await sharp(normalized.body).resize(480,480,{fit:"inside",withoutEnlargement:true}).webp().toBuffer();
    return {body:normalized.body,thumb,details:{...meta,kind:"photo",mime:normalized.contentType,name:normalized.contentType===mime?meta.name:meta.name.replace(/\.[^.]+$/,".jpg")}};
  }
  if(/^(audio|video)\//.test(mime)){
    const input=new Input({source:new BufferSource(data),formats:[MP4,QTFF,WEBM]});
    try{
      const format=await input.getFormat(),voice=mime.startsWith("audio");
      check(mime.endsWith("webm")?format===WEBM:ext==="mov"?format===QTFF:format===MP4);
      const videos=await input.getVideoTracks(),audios=await input.getAudioTracks();
      check(videos.length===(voice?0:1)&&audios.length<2&&(!voice||audios.length===1));
      if(audios.length)check((format===WEBM?["opus"]:voice?["aac","opus"]:["aac"]).includes(await audios[0].getCodec()));
      if(videos.length){
        const video=videos[0];
        check((format===WEBM?["vp8","vp9"]:["avc","hevc"]).includes(await video.getCodec()));
        const w=await video.getDisplayWidth(),h=await video.getDisplayHeight();
        check(w>0&&h>0&&Math.max(w,h)<=4096&&w*h<=8847360);
      }
      const duration=await input.computeDuration();
      check(duration>0&&duration<=600);
      return {body:data,details:{...meta,kind:voice?"voice":"video",duration}};
    }finally{input.dispose();}
  }
  if(ext==="txt"){
    const text=new TextDecoder("utf8",{fatal:true}).decode(data);
    check(!/[\0-\x08\x0b\x0c\x0e-\x1f]|<\s*[!a-z]|^\s*(#!|@echo|powershell|function\s|import\s|javascript:)/im.test(text));
  }else if(ext==="pdf"){
    const pdf=data.toString("latin1");
    check(detectTripAttachmentType(data,mime)&&/%%EOF\s*$/.test(pdf)&&/\/Type\s*\/Catalog/.test(pdf)&&
      !/\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction|AA|RichMedia|Encrypt|ObjStm)\b|<script|#[0-9a-f]{2}/i.test(pdf));
  }else await checkOffice(data,ext);
  return {body:data,details:{...meta,kind:"document"}};
}
