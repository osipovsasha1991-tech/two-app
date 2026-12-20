import type { ReminderRequest, ReminderResult, ReminderTransaction } from "./partner-event-reminder.mjs";
export interface RouteDependencies<Session extends { userId: string }> {
  /** Return null on a failed session, origin, CSRF or mutation check. */
  authorizeMutation(request: Request): Promise<Session | null>;
  /** Enforce the limit on the bytes actually read, even without Content-Length. */
  readJson(request: Request, byteLimit: number): Promise<unknown>;
  transact(
    request: ReminderRequest,
    work: (tx: ReminderTransaction) => Promise<ReminderResult>,
    session: Session,
  ): Promise<ReminderResult>;
  cooldownMs?: number;
}
export function makeReminderRoute<Session extends { userId: string }>(
  dependencies: RouteDependencies<Session>,
): (request: Request) => Promise<Response>;
