import { readFileSync } from "node:fs";
import path from "node:path";

export function GET() {
  const page = readFileSync(
    path.join(process.cwd(), "src/app/tasks/tracker.html"),
    "utf8",
  );
  return new Response(page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "no-store",
    },
  });
}
