import { createServer } from "node:http";

const received = new Set();
// Only the local, unpublished sink accepts one-shot synthetic failures.
const failures = new Map();
// Unpublished local test transport only. Capture the latest synthetic reminder
// per random test endpoint in memory so tests can exercise its opaque click tag.
const reminders = new Map();
const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(204, { "Cache-Control": "no-store" }).end();
    return;
  }
  const check = /^\/partner\/([0-9a-f-]{36})$/u.exec(request.url ?? "");
  if (request.method==="GET" && check) {
    response.writeHead(200,{"Cache-Control":"no-store","Content-Type":"application/json"})
      .end(JSON.stringify(reminders.get(check[1])??{count:0}));
    return;
  }
  const receivedCheck = /^\/received\/([0-9a-f-]{36})$/u.exec(request.url ?? "");
  if (request.method === "GET" && receivedCheck) {
    response.writeHead(received.has(receivedCheck[1]) ? 204 : 404, { "Cache-Control": "no-store" }).end();
    return;
  }
  const simulate = /^\/simulate\/(404|410|503)\/([0-9a-f-]{36})$/u.exec(request.url ?? "");
  if(request.method==="POST" && simulate && failures.size<100){
    failures.set(simulate[2],Number(simulate[1]));
    response.writeHead(204).end();
    return;
  }
  const match = /^\/push\/([0-9a-f-]{36})$/u.exec(request.url ?? "");
  if (request.method !== "POST" || !match) {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }
  let bytes = 0;
  const chunks=[];
  for await (const chunk of request) {
    bytes += chunk.length;
    chunks.push(chunk);
    if (bytes > 16 * 1024) {
      response.writeHead(413, { "Cache-Control": "no-store" }).end();
      return;
    }
  }
  const failure=failures.get(match[1]);
  if(failure){
    failures.delete(match[1]);
    response.writeHead(failure).end();
    return;
  }
  try {
    const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if(data.type==="partner_reminder"){
      if(reminders.size>=256)reminders.delete(reminders.keys().next().value);
      reminders.set(match[1],{count:(reminders.get(match[1])?.count??0)+1,title:data.title,body:data.body,tag:data.tag,url:data.url});
    }
  } catch { /* Other tests also exercise opaque binary messages. */ }
  received.add(match[1]);
  response.writeHead(201, { "Cache-Control": "no-store" }).end();
});

server.listen(8765, "0.0.0.0", () => process.stdout.write("Local Web Push sink ready on port 8765.\n"));
