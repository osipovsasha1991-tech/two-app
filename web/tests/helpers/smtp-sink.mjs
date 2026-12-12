import net from "node:net";

/** Minimal loopback-only SMTP sink for integration tests; it never relays mail. */
export async function createSmtpSink() {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.write("220 localhost TWO test SMTP sink\r\n");
    let buffered = "";
    let receivingData = false;
    let currentMessage = [];
    const handleLine = (line) => {
      if (receivingData) {
        if (line === ".") {
          receivingData = false;
          messages.push(currentMessage.join("\r\n"));
          currentMessage = [];
          socket.write("250 2.0.0 accepted by local test sink\r\n");
        } else {
          currentMessage.push(line.startsWith("..") ? line.slice(1) : line);
        }
        return;
      }

      const command = line.slice(0, 4).toUpperCase();
      if (command === "EHLO" || command === "HELO") {
        socket.write("250-localhost\r\n250 SIZE 10485760\r\n");
      } else if (command === "DATA") {
        receivingData = true;
        socket.write("354 end with <CRLF>.<CRLF>\r\n");
      } else if (command === "QUIT") {
        socket.end("221 2.0.0 closing connection\r\n");
      } else if (["MAIL", "RCPT", "RSET", "NOOP"].includes(command)) {
        socket.write("250 2.0.0 ok\r\n");
      } else {
        socket.write("502 5.5.1 unsupported command\r\n");
      }
    };

    socket.on("data", (chunk) => {
      buffered += chunk;
      let end;
      while ((end = buffered.indexOf("\r\n")) !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        handleLine(line);
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The local SMTP test sink did not bind to a TCP port.");
  let closed = false;

  return {
    host: "127.0.0.1",
    port: address.port,
    messages,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
