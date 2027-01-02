import {socialReceipt} from "@/lib/social-receipts";
import {db} from "@/lib/db";
import {getCurrentUser} from "@/lib/session";
import {isSameOriginRequest,consumeRateLimit} from "@/lib/security";
import {readBoundedJson} from "@/lib/request-input.mjs";
import {ContactError} from "@/lib/contact-server";
import {circles,options,change,uuid} from "@/lib/circle-server";
import {getPrivatePhoto} from "@/lib/object-storage";
import sharp from "sharp";

const headers={"Cache-Control":"private, no-store","Vary":"Cookie","X-Content-Type-Options":"nosniff"};
function reply(body:object,status=200){return Response.json(body,{status,headers})}

async function media(id:string,full:boolean){
  if(!uuid(id))return reply({},404);
  // No original URL, filenames, metadata or IDs from the private album leave the server.
  const find=()=>db.query(`SELECT p.object_key,p.thumb FROM circle_media p JOIN circle_seats s ON s.room=p.room
    WHERE p.id=$1 AND s.member::text=current_setting('app.user_id',true) AND s.answer='yes'`,[id]);
  const {rows:[pic]}=await find();
  if(!pic)return reply({},404);
  const data=await getPrivatePhoto(full||!pic.thumb?pic.object_key:pic.thumb);
  if(!data)return reply({},404);
  const width=full?2400:480;
  const buffer=await sharp(data.body,{limitInputPixels:50000000}).rotate()
    .resize({width,height:width,fit:"inside",withoutEnlargement:true}).webp({quality:85}).toBuffer();
  if(!(await find()).rowCount)return reply({},404);
  return new Response(new Uint8Array(buffer),{headers:{...headers,"Content-Type":"image/webp"}});
}
async function handler(req:Request){
  const write=req.method==="POST";
  if(write&&!isSameOriginRequest(req))return reply({error:"Запрос отклонён."},403);
  const user=await getCurrentUser();
  if(!user)return reply({error:"Сначала войдите в аккаунт."},401);
  const params=new URL(req.url).searchParams;
  const data=write?await readBoundedJson(req,32768).catch(()=>null):null;
  if(write&&!data)return reply({error:"Проверьте введённые данные."},400);
  const create=data?.action==="create";
  const bucket=create?"new":write?"write":params.has("image")?"image":"read";
  if(!await consumeRateLimit("circle:"+bucket+":"+user.id,create?40:write?600:2400,3600))
    return reply({error:"Слишком много запросов. Попробуйте позже."},429);
  if(!write&&params.has("image"))return media(params.get("image")||"",params.has("full")).catch(()=>reply({},404));
  const client=await db.connect();
  let destroy=false;
  try{
    await client.query("BEGIN");
    if(!(await client.query("SELECT 1 WHERE current_setting('app.user_id',true)=$1",[user.id])).rowCount)
      throw new ContactError("Войдите заново.",401);
    const receipt=await socialReceipt(client,req,user.id,data);
    let result;
    if(!write&&params.has("options"))result=await options(client,user.id,params.get("album")||undefined);
    else{
      const current=receipt?.duplicate?receipt.room??undefined:data?await change(client,user.id,data):params.get("room")||undefined;
      await receipt?.save(current);
      result={...await circles(client,user.id,current),current,...(receipt?{confirmed:data?.request}:{})};
    }
    await client.query("COMMIT");
    return reply(result);
  }catch(e){
    try{await client.query("ROLLBACK")}catch{destroy=true}
    if(e instanceof ContactError)return reply({error:e.message},e.status);
    if(["23503","23505","40001"].includes((e as {code?:string}).code||""))return reply({error:"Данные изменились. Обновите раздел."},409);
    console.error("Circle operation failed",(e as {code?:string}).code?.match(/^[A-Z0-9]{5}$/)?.[0]||"unexpected");
    return reply({error:"Не удалось обновить раздел. Повторите попытку."},500);
  }finally{client.release(destroy)}
}
export {handler as GET,handler as POST};
