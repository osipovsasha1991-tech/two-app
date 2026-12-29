import { delivery } from "../../delivery";
export function GET(req: Request) {
  return delivery(req, "scheduler");
}
export function POST(req: Request) {
  return delivery(req, "scheduler");
}
