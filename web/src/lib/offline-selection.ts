import {createHash,randomUUID} from "node:crypto";
import {cookies} from "next/headers";
import type {NextResponse} from "next/server";

const options={path:"/",sameSite:"lax" as const,secure:process.env.NODE_ENV==="production"};
const week=7*86400;

// Public generation marker, unrelated to the authentication token. Only
// account changes rotate it. A late GET cannot undo a logout or a switch.
export async function resetOfflineSelection() {
  const store=await cookies();
  store.delete("two_shopping");
  store.delete("two_offline_snapshot");
  store.set("two_offline_epoch",randomUUID(),{...options,maxAge:60*86400});
}

export async function selectOfflineSpace(response:NextResponse,scope:string) {
  const epoch=(await cookies()).get("two_offline_epoch")?.value;
  const selector=createHash("sha256").update(scope).digest("hex");
  response.cookies.set("two_shopping",selector,{...options,maxAge:week});
  if(epoch) response.cookies.set("two_offline_snapshot",epoch+"."+selector,{...options,maxAge:week});
}
