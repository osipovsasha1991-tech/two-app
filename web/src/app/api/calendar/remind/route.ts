import { transactReminder } from "@/lib/calendar-reminder";
import { makeReminderRoute } from "@/lib/partner-reminder-http.mjs";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

const seconds = Number(process.env.TWO_PARTNER_REMINDER_COOLDOWN_SECONDS);
export const POST = makeReminderRoute({
  async authorizeMutation(request) {
    if (!isSameOriginRequest(request)) return null;
    const user = await getCurrentUser();
    if (!user || !await consumeRateLimit("calendar-remind:"+user.id,180,3600)) return null;
    return {userId:user.id};
  },
  readJson:readBoundedJson,
  transact:transactReminder,
  cooldownMs:Number.isInteger(seconds) && seconds>=60 && seconds<=86400 ? seconds*1000 : 300000
});
