import { createServer } from "node:http";

const configuredPort = process.env.PORT || "3000";
const port = Number(configuredPort);

if (!/^[1-9]\d{0,4}$/u.test(configuredPort) || port > 65535) {
  console.error("Maintenance server could not start: PORT must be between 1 and 65535.");
  process.exit(1);
}

const server = createServer((request, response) => {
  response.setHeader("Cache-Control", "no-store");

  if (request.method === "GET" && request.url === "/api/health") {
    response.writeHead(204);
    response.end();
    return;
  }

  response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
  response.end("Service temporarily unavailable");
});

server.on("error", () => {
  console.error("Maintenance server failed to start.");
  process.exitCode = 1;
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Maintenance server ready on 0.0.0.0:${port}.`);
});
