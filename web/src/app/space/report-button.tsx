"use client";

import { useState } from "react";

export default function ReportButton({kind,id}:{kind:"photo"|"message";id:string}) {
  const [mode,setMode]=useState<"closed"|"open"|"sending"|"sent">("closed");
  const [reason,setReason]=useState("abuse");
  const [error,setError]=useState("");
  async function send() {
    setMode("sending");
    setError("");
    try {
      const response=await fetch("/api/safety/report",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({kind,id,reason}),
      });
      if(!response.ok || !(await response.json()).success) throw new Error();
      setMode("sent");
    } catch {
      setError("Не удалось отправить жалобу. Повторите позже.");
      setMode("open");
    }
  }
  if(mode==="closed") return <button type="button" className="min-h-11 text-sm text-[var(--color-error)]" onClick={()=>setMode("open")}>Пожаловаться</button>;
  if(mode==="sent") return <p role="status">Жалоба принята. Поддержка проверит обращение.</p>;
  return <div className="grid gap-3 rounded-xl bg-[var(--paper)] p-3 text-sm text-[var(--ink)]">
    <label>Причина жалобы
      <select className="block min-h-11 w-full rounded-lg border px-2" value={reason} onChange={event=>setReason(event.target.value)} disabled={mode==="sending"}>
        <option value="abuse">Оскорбления или угрозы</option>
        <option value="explicit">Нежелательные материалы</option>
        <option value="spam">Спам или мошенничество</option>
        <option value="privacy">Нарушение приватности</option>
        <option value="other">Другая причина</option>
      </select>
    </label>
    <p>Поддержка получит причину и идентификатор материала. Партнёру уведомление не придёт.</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={mode==="sending"} onClick={()=>void send()}>Отправить жалобу</button>
    <button type="button" disabled={mode==="sending"} onClick={()=>setMode("closed")}>Отмена</button>
  </div>;
}
