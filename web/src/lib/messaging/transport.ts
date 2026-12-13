export class MessagingFailure extends Error {
  constructor(public status:number, code:string, public wait=0){super(code);}
}

export async function chatApi<T>(account:string,path:string,body?:object,signal?:AbortSignal):Promise<T>{
  const timeout=AbortSignal.timeout(15000);
  const response=await fetch("/api/messaging/"+path,{
    method:!body?"GET":path.endsWith("/settings")?"PATCH":"POST",
    body:body?JSON.stringify(body):undefined, cache:"no-store",
    headers:{"Content-Type":"application/json","X-Two-Account":account},
    signal:signal?AbortSignal.any([signal,timeout]):timeout
  });
  const result=await response.json();
  if(!response.ok) throw new MessagingFailure(response.status,result.data?.error,
    Number(response.headers.get("Retry-After"))*1000);
  return result.data;
}

// One scheduling owner across list, conversation and badge modes.
export function pollChat(run:(signal:AbortSignal)=>Promise<number>, failed:(e:unknown)=>void) {
  let timer:number|undefined, current:AbortController|undefined;
  let stopped=false, again=false, failures=0, retryAt=0;
  async function tick(){
    window.clearTimeout(timer);
    // WebKit can report offline on a reachable private HTTPS network.
    // Probe the same-origin API and back off on actual connection failures.
    if(stopped || document.hidden) return;
    if(current){again=true;return;}
    if(Date.now()<retryAt){timer=window.setTimeout(tick,retryAt-Date.now());return;}
    const task=current=new AbortController();
    let interval=0;
    try {
      interval=await run(task.signal);
      failures=0;
    } catch(e) {
      if(!task.signal.aborted){
        failed(e);
        interval=Math.min(30000,1000*2**Math.min(5,++failures));
        if(e instanceof MessagingFailure && e.status===429) retryAt=Date.now()+(e.wait||30000);
      }
    } finally {
      current=undefined;
      if(!stopped && !document.hidden){
        timer=window.setTimeout(tick,again?0:interval*(0.95+Math.random()*0.1));
        again=false;
      }
    }
  }
  function wake(){
    if(document.hidden) current?.abort();
    else void tick();
  }
  const events=["pageshow","online","offline","focus"];
  events.forEach(event=>window.addEventListener(event,wake));
  document.addEventListener("visibilitychange",wake);
  void tick();
  return {wake,stop(){
    stopped=true;
    current?.abort();
    window.clearTimeout(timer);
    events.forEach(event=>window.removeEventListener(event,wake));
    document.removeEventListener("visibilitychange",wake);
  }};
}
