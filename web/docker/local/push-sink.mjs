import { createServer } from "node:http";

const received = new Set();
const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(204, { "Cache-Control": "no-store" }).end();
    return;
  }
  const receivedCheck = /^\/received\/([0-9a-f-]{36})$/u.exec(request.url ?? "");
  if (request.method === "GET" && receivedCheck) {
    response.writeHead(received.has(receivedCheck[1]) ? 204 : 404, { "Cache-Control": "no-store" }).end();
    return;
  }
  const match = /^\/push\/([0-9a-f-]{36})$/u.exec(request.url ?? "");
  if (request.method !== "POST" || !match) {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 16 * 1024) {
      response.writeHead(413, { "Cache-Control": "no-store" }).end();
      return;
    }
  }
  received.add(match[1]);
  response.writeHead(201, { "Cache-Control": "no-store" }).end();
});

server.listen(8765, "0.0.0.0", () => process.stdout.write("Local Web Push sink ready on port 8765.\n"));
