import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit,isSameOriginRequest } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { binary,ChatError } from "@/lib/messaging/files";
import { messaging } from "@/lib/messaging/server";

export const dynamic="force-dynamic";
async function handle(request:Request, context:RouteContext<"/api/messaging/[...path]">){
  const headers=new Headers({"Cache-Control":"private, no-store"});
  const reply=(data:unknown,status=200)=>Response.json({version:1,data},{status,headers});
  const fail=(code:string,status:number)=>reply({error:code},status);
  if(process.env.TWO_MESSAGING_ENABLED!=="1") return fail("disabled",404);
  try{
    const write=request.method!=="GET";
    if(write && !isSameOriginRequest(request)) return fail("origin",403);
    const user=await getCurrentUser();
    if(!user) return fail("session_expired",401);
    if(request.headers.get("x-two-account") && request.headers.get("x-two-account")!==user.id) return fail("session_changed",401);
    const {path}=await context.params;
    const media=path[0]==="conversations" && path[2]==="files";
    const send=write && path.at(-1)==="messages";
    if(!await consumeRateLimit("messaging:"+(send?"send:":"sync:")+user.id,send?90:360,60)){
      headers.set("Retry-After","60");
      return fail("rate_limit",429);
    }
    if((path[2]==="search"||path[2]==="uploads")&&!await consumeRateLimit("messaging:"+path[2]+":"+user.id,30,60))return fail("rate_limit",429);
    const input=write&&!media?await readBoundedJson(request,65536):{};
    if(!input) return fail("invalid_request",400);
    const client=await db.connect();
    let destroy=false;
    try {
      await client.query(write||media?"BEGIN":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const data=media?await binary(client,user.id,path,request):await messaging(client,user.id,path,request.method,new URL(request.url).searchParams,input);
      await client.query("COMMIT");
      return data instanceof Response?data:reply(data);
    } catch(error){
      try { await client.query("ROLLBACK"); } catch {destroy=true;}
      throw error;
    } finally {client.release(destroy);}
  }catch(error){
    if(error instanceof ChatError) return fail(error.code,error.status);
    const code=(error as {code?:unknown})?.code;
    console.error("Messaging request failed",{requestId:crypto.randomUUID(),sqlState:typeof code==="string" && /^[0-9A-Z]{5}$/.test(code)?code:undefined});
    return fail("temporarily_unavailable",503);
  }
}
export {handle as GET,handle as POST,handle as PATCH,handle as PUT};
