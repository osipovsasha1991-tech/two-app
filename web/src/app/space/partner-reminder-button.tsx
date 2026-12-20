"use client";
import { useEffect, useMemo, useState } from "react";
import { makeReminderAction } from "@/lib/partner-reminder-action.mjs";
import { useUpdateBlocker } from "../pwa-activity";

export function PartnerReminderButton({eventId,occurrenceId}:{eventId:string;occurrenceId:string}) {
  const [state,setState]=useState<"idle"|"pending"|"queued"|"unknown"|"blocked"|"limited">("idle");
  const [until,setUntil]=useState(0);
  useUpdateBlocker(state==="pending" || state==="unknown");
  const remind=useMemo(()=>makeReminderAction({eventId,occurrenceId},async body=>{
    const response=await fetch("/api/calendar/remind",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)
    });
    const data=await response.json();
    if ((response.status===202 && data.status==="queued") || (response.status===200 && data.status==="duplicate")
      || (response.status===429 && data.status==="cooldown" && Number.isSafeInteger(data.retryAfterMs))) return data;
    if ([400,403,404,409,415].includes(response.status)) return {status:"unavailable"};
    throw Error("unconfirmed");
  }),[eventId,occurrenceId]);
  useEffect(()=>{
    if (!until) return;
    const timer=setTimeout(()=>{setUntil(0);setState("idle");},Math.max(0,until-Date.now()));
    return ()=>clearTimeout(timer);
  },[until]);
  async function send() {
    setState("pending");
    try {
      const result=await remind();
      if (result.status==="cooldown") {
        setUntil(Date.now()+result.retryAfterMs);
        setState("limited");
      } else if (result.status==="queued" || result.status==="duplicate") {
        setState("queued");
        setUntil(Date.now()+5000);
      } else setState("blocked");
    } catch {setState("unknown");}
  }
  return <div className="mt-3 border-t border-[var(--line)] pt-2 text-sm" aria-live="polite">
    {state==="unknown" && <p>Не удалось подтвердить отправку</p>}
    {state==="blocked" && <p>Сейчас не удалось напомнить партнёру</p>}
    <button type="button" onClick={send} disabled={state==="pending"||Boolean(until)}
      className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-left font-medium text-[var(--forest)]">
      <svg aria-hidden="true" width="17" height="17" className="shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
        <path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8ZM10 20a2.5 2.5 0 0 0 4 0M12 2v1"/>
      </svg>
      {state==="pending"?"Отправляем…":state==="queued"?"Напоминание в очереди":state==="limited"?"Уже напомнили":state==="unknown"?"Повторить":"Напомнить партнёру"}
    </button>
    {state==="limited" && <p className="mt-1 text-xs text-[var(--muted)]">Снова доступно в {new Date(until).toLocaleTimeString("ru-RU")}</p>}
  </div>;
}
