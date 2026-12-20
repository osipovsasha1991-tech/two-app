// Older installed PWAs may still request the retired catalog preview.
export function GET() {
  return new Response(null, {status:410, headers:{"Cache-Control":"no-store"}});
}
