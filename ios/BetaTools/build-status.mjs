// Read-only check for the exact build uploaded by this workflow.
// Never retry a submission on an unavailable or pending processing status.
import { sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const bundle = "ru.only-two.app.staging";
const version = "1.0.0";
const build = "22";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

async function get(path, filters) {
  const {IOS_ASC_KEY_ID:kid, IOS_ASC_ISSUER_ID:iss, IOS_ASC_KEY_BASE64:pem} = process.env;
  const iat = Math.floor(Date.now()/1000);
  const query = Object.entries(filters).map(([field,value]) => "filter["+field+"]="+value).join("&");
  const resource=path+"?"+query;
  const header = encode({alg:"ES256",kid,typ:"JWT"});
  const payload = encode({iss,iat,exp:iat+120,aud:"appstoreconnect-v1",scope:["GET "+resource]});
  const data = header+"."+payload;
  const signature = sign("sha256",Buffer.from(data),{key:Buffer.from(pem,"base64"),dsaEncoding:"ieee-p1363"});
  const response = await fetch("https://api.appstoreconnect.apple.com"+resource,{
    redirect:"error", signal:AbortSignal.timeout(20000),
    headers:{Authorization:"Bearer "+data+"."+signature.toString("base64url")}
  });
  if (!response.ok) {
    console.log("App Store Connect status request returned HTTP",response.status);
    throw Error("Status unavailable");
  }
  return (await response.json()).data;
}

export async function inspect(read=get) {
  const apps=await read("/v1/apps",{bundleId:bundle});
  if (apps.length!==1 || apps[0].attributes.bundleId!==bundle || apps[0].id!=="6849224130") throw Error("App mismatch");
  const rows=await read("/v1/builds",{app:apps[0].id,version:build,
    "preReleaseVersion.version":version,"preReleaseVersion.platform":"IOS"});
  if (rows.length===0) return "PENDING";
  if (rows.length!==1 || rows[0].attributes.version!==build) throw Error("Build mismatch");
  const {expired,processingState}=rows[0].attributes;
  if (expired) return "EXPIRED";
  if (!["VALID","FAILED","INVALID","PROCESSING"].includes(processingState)) throw Error("Unknown state");
  return processingState;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    for(let i=0;i<30;i++){
      const state=await inspect();
      console.log("App Store Connect iOS 1.0.0 (22) processing:",state);
      if(state==="VALID") break;
      if(["FAILED","INVALID","EXPIRED"].includes(state)) { process.exitCode=1; break; }
      if(i===29) { process.exitCode=1; break; }
      await delay(30000);
    }
  } catch {
    process.exitCode=1;
    console.log("Could not confirm processing. Check App Store Connect. Do not retry the upload.");
  }
}
