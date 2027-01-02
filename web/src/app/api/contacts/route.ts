import {socialReceipt} from "@/lib/social-receipts";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { isSameOriginRequest,consumeRateLimit } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { validContactCommand } from "@/lib/contact-input.mjs";
import { ContactError, changeContacts, directory } from "@/lib/contact-server";

function reply(body:object,status=200){
  return Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Vary":"Cookie"}});
}
async function contacts(request:Request){
  const write=request.method==="POST";
  if(write&&!isSameOriginRequest(request))return reply({error:"Запрос отклонён."},403);
  const user=await getCurrentUser();
  if(!user)return reply({error:"Сначала войдите в аккаунт."},401);
  const input=write?await readBoundedJson(request,4096).catch(()=>null):null;
  if(write&&(!input||!validContactCommand(input)))return reply({error:"Проверьте данные заявки."},400);
  if(input){
    const key=String(input.action);
    const limit=key==="lookup"?36:key==="request"||key==="issue"||key==="report"?15:80;
    if(!await consumeRateLimit("contacts:"+key+":"+user.id,limit,3600))return reply({error:"Слишком много попыток. Попробуйте позже."},429);
  }
  const client=await db.connect();
  let destroy=false;
  try{
    await client.query("BEGIN");
    if(!(await client.query("SELECT 1 WHERE current_setting('app.user_id',true)=$1",[user.id])).rowCount)
      throw new ContactError("Аккаунт изменился. Войдите заново.",401);
    const receipt=await socialReceipt(client,request,user.id,input);
    const extra=input&&!receipt?.duplicate?await changeContacts(client,user.id,input):{};
    await receipt?.save();
    const result=await directory(client,user.id);
    await client.query("COMMIT");
    return reply({...result,...extra,...(receipt?{confirmed:input?.request}:{})});
  }catch(error){
    try{await client.query("ROLLBACK")}catch{destroy=true}
    if(error instanceof ContactError)return reply({error:error.message},error.status);
    if((error as {code?:string}).code==="23505")return reply({error:input?.action==="save"?"Это имя уже занято.":"Заявка уже существует."},409);
    console.error("Contact operation failed");
    return reply({error:"Не удалось обновить контакты. Попробуйте ещё раз."},500);
  }finally{client.release(destroy)}
}
export {contacts as GET,contacts as POST};
